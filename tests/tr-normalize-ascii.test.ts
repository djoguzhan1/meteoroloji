import { describe, expect, it } from "vitest";
import { normalizeTrAscii } from "@/lib/weather-client";

// Catalog keys are ASCII transliterations; the old chain lowercased before mapping
// İ, which produced "i" + U+0307 and never matched "inegol" / "iznik".
describe("normalizeTrAscii (Türkçe İ/I küçük harf)", () => {
  it("İ ile başlayan ilçe adlarını katalog anahtarına çevirir", () => {
    expect(normalizeTrAscii("İnegöl")).toBe("inegol");
    expect(normalizeTrAscii("İznik")).toBe("iznik");
  });

  it("büyük I ve ASCII büyük harfleri doğru çevirir", () => {
    expect(normalizeTrAscii("Iğdır")).toBe("igdir");
    expect(normalizeTrAscii("ISPARTA")).toBe("isparta");
    expect(normalizeTrAscii("Işıklar")).toBe("isiklar");
  });

  it("birleşik nokta (U+0307) üretmez", () => {
    expect(normalizeTrAscii("İnegöl")).not.toContain("\u0307");
  });
});
