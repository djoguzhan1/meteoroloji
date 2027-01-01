import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSkewTMarkerCollisions } from "../components/SkewTCanvas";
import { formatCompactBursaWarningPillTr } from "../lib/bursa-radar-warning-ui";
import {
  RadarLabelCollider,
  formatCompactHotspotPillTr,
  getRadarHudReservedRects
} from "../lib/radar-intel-ui";

describe("Site Geneli Sekme Bazlı Çakışma Önleme & Rasathane Tasarım Doğrulaması", () => {
  it("1. Skew-T sağ eksen LCL / LFC / EL etiket çarpışma çözücüsü birbirine yakın seviyeleri üst üste bindirmez", () => {
    // LFC (349px) ve LCL (352px) yalnızca 3px aralıklı olduğunda en az 14px dikey boşluk bırakır
    const closePair = resolveSkewTMarkerCollisions(
      [
        { label: "LCL", color: "#f59e0b", rawY: 352 },
        { label: "LFC", color: "#ef4444", rawY: 349 },
        { label: "EL", color: "#94a3b8", rawY: 96 }
      ],
      14,
      30,
      390
    );

    expect(closePair).toHaveLength(3);
    expect(closePair[0].label).toBe("EL");
    expect(closePair[1].label).toBe("LFC");
    expect(closePair[2].label).toBe("LCL");
    expect(closePair[2].labelY - closePair[1].labelY).toBeGreaterThanOrEqual(14);
    expect(closePair[1].labelY - closePair[0].labelY).toBeGreaterThanOrEqual(14);

    // Alt sınıra (maxY = 390) dayanan 3 etiket geriye doğru esnetilerek çerçeve dışına taşmaz
    const bottomCluster = resolveSkewTMarkerCollisions(
      [
        { label: "EL", color: "#94a3b8", rawY: 384 },
        { label: "LFC", color: "#ef4444", rawY: 387 },
        { label: "LCL", color: "#f59e0b", rawY: 389 }
      ],
      14,
      30,
      390
    );
    expect(bottomCluster[2].labelY).toBeLessThanOrEqual(390);
    expect(bottomCluster[2].labelY - bottomCluster[1].labelY).toBeGreaterThanOrEqual(14);
    expect(bottomCluster[1].labelY - bottomCluster[0].labelY).toBeGreaterThanOrEqual(14);
  });

  it("2. Küresel Z-Index merdiveni: CommandPalette (z-80) > CitySearch (z-65) > ScanBeam (z-55) > Header/Nav (z-50) > Dashboard Search (z-30)", () => {
    const repoRoot = path.resolve(__dirname, "..");

    const paletteSrc = fs.readFileSync(
      path.join(repoRoot, "components/CommandPalette.tsx"),
      "utf-8"
    );
    expect(paletteSrc).toContain("z-[80]");

    const searchSrc = fs.readFileSync(
      path.join(repoRoot, "components/CitySearch.tsx"),
      "utf-8"
    );
    expect(searchSrc).toContain("z-[65]");

    const stageSrc = fs.readFileSync(
      path.join(repoRoot, "components/RouteTransitionStage.tsx"),
      "utf-8"
    );
    expect(stageSrc).toContain("top-[98px] sm:top-[53px]");
    expect(stageSrc).toContain("z-[55]");

    const shellSrc = fs.readFileSync(
      path.join(repoRoot, "components/AppShell.tsx"),
      "utf-8"
    );
    expect(shellSrc).toContain("pt-[110px] sm:pt-[74px]");
    expect(shellSrc).toContain("pb-safe-nav");
    expect(shellSrc).toContain("new ResizeObserver");

    const dashSrc = fs.readFileSync(
      path.join(repoRoot, "components/DashboardView.tsx"),
      "utf-8"
    );
    expect(dashSrc).toContain("relative z-30 flex flex-wrap items-center justify-between");
  });

  it("3. 5 Sekme Dikey/Yatay Şerit İzolasyonu: Meteogram 7-bant ayrımı, TimeScrubber tooltip kanalı, Radar birleşik HUD ve Cumulus tekerlek kilidi", () => {
    const repoRoot = path.resolve(__dirname, "..");

    // Sekme 1: Hava — Faz 3 Birleşik Saatlik Şerit sıfır-çakışmalı dikey kanallar, 0 sol Y-ekseni örtüşmesi ve şeffaf mask-image
    const meteogramSrc = fs.readFileSync(
      path.join(repoRoot, "components/HourlyForecastStrip.tsx"),
      "utf-8"
    );
    expect(meteogramSrc).toContain("export const HOURLY_COL_W = 84;");
    expect(meteogramSrc).toContain("export const HOURLY_STAGE_H = 308;");
    expect(meteogramSrc).toContain("export const HOURLY_CURVE_TOP = 136;");
    expect(meteogramSrc).toContain("export const HOURLY_CURVE_BOT = 188;");
    expect(meteogramSrc).toContain("export const HOURLY_CURVE_FLOOR_Y = 196;");
    // Sol w-12 Y-ekseni çakışması ve gündüz temasında koyu blok bırakan sabit kenar maskeleri kesinlikle bulunmaz
    expect(meteogramSrc).not.toContain("w-12");
    expect(meteogramSrc).not.toContain("from-[#0b101d]");
    expect(meteogramSrc).not.toContain("bg-[#060a13]");
    expect(meteogramSrc).toContain("maskImage");
    expect(meteogramSrc).toContain("WebkitMaskImage");
    // Ayrık, çakışmasız dikey bantlar: [6..26], [28..48], [52..90], [94..120], eğri [136..196], [202..256], [262..298]
    expect(meteogramSrc).toContain("top-[6px] h-[20px]");
    expect(meteogramSrc).toContain("top-[28px] h-[20px]");
    expect(meteogramSrc).toContain("top-[52px] h-[38px]");
    expect(meteogramSrc).toContain("top-[94px] h-[26px]");
    expect(meteogramSrc).toContain("top-[202px] h-[54px]");
    expect(meteogramSrc).toContain("top-[262px] h-[36px]");

    const scrubberSrc = fs.readFileSync(
      path.join(repoRoot, "components/TimeScrubber.tsx"),
      "utf-8"
    );
    expect(scrubberSrc).not.toContain("-top-8");
    expect(scrubberSrc).toContain('className="relative pt-6"');

    // Sekme 2: Radar — Birleşik esnek üst HUD kuşağı (dar ekranda lejant ve butonlar üst üste binmez)
    const radarSrc = fs.readFileSync(
      path.join(repoRoot, "components/LiveRadarMap.tsx"),
      "utf-8"
    );
    expect(radarSrc).toContain(
      "inset-x-3 top-3 z-20 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"
    );

    // Sekme 5: Bulut Savaşı — Non-passive wheel kilidi ve mobil güvenli arena yüksekliği
    const cumulusSrc = fs.readFileSync(
      path.join(repoRoot, "components/CumulusGameView.tsx"),
      "utf-8"
    );
    expect(cumulusSrc).not.toContain("onWheel={handleWheel}");
    expect(cumulusSrc).toContain('canvas.addEventListener("wheel", onWheel, { passive: false })');
    expect(cumulusSrc).toContain("100svh-196px");

    // Faz 4: ExtendedDailyForecastPanel sıfır negatif marj taşması, HeroSceneView 360px kokpit kadran gizleme ve globals.css #hibrit temizliği
    const dailySrc = fs.readFileSync(
      path.join(repoRoot, "components/ExtendedDailyForecastPanel.tsx"),
      "utf-8"
    );
    expect(dailySrc).not.toContain("-mx-1.5");
    expect(dailySrc).toContain("min-w-[3.05rem] sm:min-w-[3.5rem]");

    const heroSrc = fs.readFileSync(
      path.join(repoRoot, "components/HeroSceneView.tsx"),
      "utf-8"
    );
    expect(heroSrc).toContain("line-clamp-2 break-words");

    const globalsCss = fs.readFileSync(
      path.join(repoRoot, "app/globals.css"),
      "utf-8"
    );
    expect(globalsCss).not.toContain("#hibrit");
    expect(globalsCss).toContain("#kar-simsek");
    expect(globalsCss).toContain("#saatlik");
    expect(globalsCss).toContain("#haftalik");
    expect(globalsCss).toContain("#hava-kalitesi");
  });

  it("4. Radar Haritası Birleşik AABB Etiket Çakışma Önleyici & Sadeleştirilmiş HUD Kuralları", () => {
    // A) RadarLabelCollider: HUD güvenli bölgelerine, harita dışına veya dolu etikete asla taşmaz
    const reserved = getRadarHudReservedRects(616, 578, {
      showIntelPill: true,
      showBursaPill: true
    });
    const collider = new RadarLabelCollider({
      viewportWidth: 616,
      viewportHeight: 578,
      reservedRects: reserved
    });

    // Üst-sol HUD içine veya sol kenar dışına denk gelen uzun etiket reddedilir
    expect(collider.tryPlaceCentered(120, 32, 160, 22, 6)).toBe(false);
    expect(collider.tryPlaceCentered(20, 320, 140, 22, 6)).toBe(false);
    expect(collider.tryPlaceCentered(600, 320, 140, 22, 6)).toBe(false);

    // Açık alanda ilk etiket yerleşir; aynı kutuyu kesen ikinci etiket kesin reddedilir
    expect(collider.tryPlaceCentered(320, 280, 120, 22, 6)).toBe(true);
    expect(collider.tryPlaceCentered(340, 284, 110, 22, 6)).toBe(false);
    // Dikeyde güvenli boşluk varsa ikinci etiket kabul edilir
    expect(collider.tryPlaceCentered(320, 312, 120, 22, 6)).toBe(true);

    // B) Kısa kapsül metin biçimlendiriciler
    expect(
      formatCompactBursaWarningPillTr(
        { nameTr: "Uludağ (Oteller / Zirve)", status: "active", etaMinutes: 0 },
        "KAR"
      )
    ).toBe("Uludağ · KAR");
    expect(
      formatCompactHotspotPillTr({
        nameTr: "Marmara Açıkları (Batı)",
        initiationConfidencePct: 57,
        expectedOnsetMin: 105
      })
    ).toBe("Marmara Batı %57 +105d");

    // C) LiveRadarMap.tsx sadeleştirilmiş HUD & alt-sağ zoom dok kilidi
    const radarSrc = fs.readFileSync(
      path.join(path.resolve(__dirname, ".."), "components/LiveRadarMap.tsx"),
      "utf-8"
    );
    expect(radarSrc).toContain("bottom-14 right-3 z-20");
    expect(radarSrc).toContain("radarVisualPlan");
    expect(radarSrc).toContain("whitespace-nowrap");
    expect(radarSrc).not.toContain("Tıkla: Nokta & DEM Rakım Ölç");
  });
});
