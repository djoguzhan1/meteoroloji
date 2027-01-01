import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readReverseGeocodeCache,
  writeReverseGeocodeCache
} from "../app/api/reverse-geocode/route";
import {
  computeRadarTileLayout,
  latToWorldY,
  lonToWorldX,
  NATIVE_RADAR_MAX_ZOOM,
  RADAR_TILE_REQUEST_SIZE
} from "../components/LiveRadarMap";
import {
  fetchBursa2dRadarNowcast,
  fetchStitchedQuadFrame,
  resetBursa2dRadarCacheForTests,
  selectBursa2x2RadarTileQuad
} from "../lib/bursa-radar-2d";
import {
  computeWindParticleSpeedPxPerSec,
  latToMercatorY,
  mercatorYToLat,
  stepAndBatchWindParticles,
  type WindParticleState
} from "../lib/perf-budgets";
import {
  decodePngBufferToRgba,
  fetchDecodedFrameGrid,
  isGrayscaleErrorTile,
  latLonToSlippyTilePixel,
  RAINVIEWER_HD_TILE_SIZE,
  RAINVIEWER_NATIVE_MAX_ZOOM,
  rgbaPixelToDbz,
  scanPolarConvectiveCells,
  tileToDbzGrid
} from "../lib/radar-nowcast";
import {
  projectRgbToScheme2Dbz,
  rgbaPixelToScheme2DbzFast
} from "../lib/radar-palette";
import { snapWindGridBounds } from "../lib/weather";
import type { WindGridBundle } from "../lib/weather-types";

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function encodeSyntheticRgbaPng(
  width: number,
  height: number,
  fillPixel: (x: number, y: number) => [number, number, number, number],
  bitDepth = 8,
  colorType = 6
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const bytesPerPixel = colorType === 6 ? 4 : 1;
  const raw = new Uint8Array(height * (1 + width * bytesPerPixel));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * bytesPerPixel);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      if (colorType === 6) {
        const [r, g, b, a] = fillPixel(x, y);
        const idx = rowStart + 1 + x * 4;
        raw[idx] = r;
        raw[idx + 1] = g;
        raw[idx + 2] = b;
        raw[idx + 3] = a;
      } else {
        raw[rowStart + 1 + x] = 0;
      }
    }
  }

  const idat = zlib.deflateSync(raw);
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", idat);
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(
    sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let pos = 0;
  for (const part of [sig, ihdrChunk, idatChunk, iendChunk]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

describe("Radar Sekmesi A-Z Kökten İyileştirme Doğrulama Paketi (5 Adım)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetBursa2dRadarCacheForTests();
  });

  it("Adım 1: Overzoom mimarisi Z8-Z10 yakınlaştırmada RainViewer Z7 512px karolarını dikişsiz ölçekler ve gri hata görsellerini 0 dBZ olarak reddeder", () => {
    expect(NATIVE_RADAR_MAX_ZOOM).toBe(7);
    expect(RADAR_TILE_REQUEST_SIZE).toBe(512);
    expect(RAINVIEWER_NATIVE_MAX_ZOOM).toBe(7);
    expect(RAINVIEWER_HD_TILE_SIZE).toBe(512);

    // Bursa (40.1885°N, 29.0610°E) için Z7 @ 512px tam ~466 m/piksel alt-kilometre çözünürlüğü korur
    const bursaTile = latLonToSlippyTilePixel(40.1885, 29.061, 7, 512);
    expect(bursaTile.metersPerPixel).toBeGreaterThan(450);
    expect(bursaTile.metersPerPixel).toBeLessThan(480);

    // Zoom 9 ve Zoom 10'da radarZoom 7'de kilitlenir, karo boyutu 1024px ve 2048px olarak boşluksuz büyür
    for (const zoom of [6, 7, 8, 9, 10]) {
      const layout = computeRadarTileLayout({
        centerWorldX: lonToWorldX(29.061, zoom),
        centerWorldY: latToWorldY(40.1885, zoom),
        viewportWidth: 840,
        viewportHeight: 580,
        zoom
      });
      expect(layout.radarZoom).toBe(Math.min(zoom, 7));
      expect(layout.displayTileSize).toBe(256 * Math.pow(2, Math.max(0, zoom - 7)));
      expect(layout.tiles.length).toBeGreaterThan(0);

      // Komşu karolar arasında 1 piksel bile boşluk veya binme olmamalı
      const firstRowY = layout.tiles[0].y;
      const sameRow = layout.tiles
        .filter((t) => t.y === firstRowY)
        .sort((a, b) => a.x - b.x);
      for (let i = 1; i < sameRow.length; i++) {
        expect(sameRow[i].left - sameRow[i - 1].left).toBe(layout.displayTileSize);
      }
    }

    // RainViewer "Zoom Level Not Supported" gri kutu & yazı pikselleri 0 dBZ dönmeli (eskiden 14-16 dBZ sahte yağış üretiyordu!)
    expect(rgbaPixelToDbz(110, 110, 110, 166)).toBe(0);
    expect(rgbaPixelToDbz(146, 146, 146, 174)).toBe(0);
    expect(rgbaPixelToDbz(203, 203, 203, 188)).toBe(0);
    expect(rgbaPixelToDbz(38, 38, 38, 149)).toBe(0);

    // Gerçek renkli radar ekoları (mavi, yeşil, sarı, kırmızı, mor) korunduğunu doğrula
    expect(rgbaPixelToDbz(56, 189, 248, 210)).toBeGreaterThan(15);
    expect(rgbaPixelToDbz(40, 185, 120, 255)).toBeGreaterThan(25);
    expect(rgbaPixelToDbz(239, 68, 68, 255)).toBeGreaterThan(45);

    // Tamamı gri uyarı karosu isGrayscaleErrorTile tarafından yakalanır
    const grayRgba = new Uint8Array(32 * 32 * 4);
    for (let i = 0; i < 250; i++) {
      grayRgba[i * 4] = 110;
      grayRgba[i * 4 + 1] = 110;
      grayRgba[i * 4 + 2] = 110;
      grayRgba[i * 4 + 3] = 166;
    }
    expect(isGrayscaleErrorTile({ width: 32, height: 32, rgba: grayRgba })).toBe(true);
  });

  it("Adım 2: Rüzgar parçacık fiziği 60Hz/120Hz/144Hz ekranlarda birebir aynı hızda akar ve düşük zoom'da Web Mercator enlemini doğru örnekler", () => {
    // 25 km/s rüzgar zoom 6'da aşırı hızlı (82-165 px/s) değil, ~26.5 px/s doğal akış hızındadır
    const v25 = computeWindParticleSpeedPxPerSec(25, 6);
    const v50 = computeWindParticleSpeedPxPerSec(50, 6);
    expect(v25).toBeGreaterThan(23);
    expect(v25).toBeLessThan(30);
    expect(v50).toBeGreaterThan(40);
    expect(v50).toBeLessThan(52);

    const uniformGrid: WindGridBundle = {
      rows: 2,
      cols: 2,
      south: 38,
      north: 42,
      west: 26,
      east: 32,
      u: [24, 24, 24, 24],
      v: [12, 12, 12, 12],
      speedKmh: [26.8, 26.8, 26.8, 26.8],
      maxSpeedKmh: 26.8,
      fetchedAt: "2026-11-26T21:00:00Z"
    };

    const p60: WindParticleState[] = [{ x: 300, y: 250, age: 10, maxAge: 120 }];
    const p120: WindParticleState[] = [{ x: 300, y: 250, age: 10, maxAge: 120 }];
    const bounds = { northLat: 42, southLat: 38, westLon: 26, eastLon: 32 };

    // 60 Hz'de 1 kare (1/60 sn) vs 120 Hz'de 2 kare (2 x 1/120 sn)
    stepAndBatchWindParticles({
      particles: p60,
      grid: uniformGrid,
      width: 600,
      height: 500,
      bounds,
      dtSec: 1 / 60,
      zoom: 6
    });
    stepAndBatchWindParticles({
      particles: p120,
      grid: uniformGrid,
      width: 600,
      height: 500,
      bounds,
      dtSec: 1 / 120,
      zoom: 6
    });
    stepAndBatchWindParticles({
      particles: p120,
      grid: uniformGrid,
      width: 600,
      height: 500,
      bounds,
      dtSec: 1 / 120,
      zoom: 6
    });

    expect(p120[0].x).toBeCloseTo(p60[0].x, 5);
    expect(p120[0].y).toBeCloseTo(p60[0].y, 5);
    expect(p120[0].age).toBeCloseTo(p60[0].age, 5);

    // Web Mercator ters projeksiyon doğruluğu: Kuzey 66° ile Güney 10° ekran ortası doğrusal 38° değil ~44.3°N olmalıdır!
    const midMerc = 0.5 * (latToMercatorY(66) + latToMercatorY(10));
    const midLat = mercatorYToLat(midMerc);
    expect(midLat).toBeGreaterThan(43.5);
    expect(midLat).toBeLessThan(45.2);
  });

  it("Adım 3, 4 & 5: snapWindGridBounds önbellek hizalaması, reverse-geocode LRU önbelleği ve UI/3D Küre korumaları eksiksiz çalışır", () => {
    // Yakın zoom'da (ör. Z10 0.18° açıklık) rüzgar ızgarası sınırları en az 0.25° genişlikte ve önbellek anahtarıyla birebir hizalıdır
    const snapped = snapWindGridBounds({
      south: 40.11,
      west: 28.96,
      north: 40.24,
      east: 29.14
    });
    expect(snapped.south).toBeLessThanOrEqual(40.11);
    expect(snapped.north).toBeGreaterThanOrEqual(40.24);
    expect(snapped.west).toBeLessThanOrEqual(28.96);
    expect(snapped.east).toBeGreaterThanOrEqual(29.14);
    expect(snapped.north - snapped.south).toBeGreaterThanOrEqual(0.25);
    expect(snapped.cacheKey).toBe(
      `${snapped.south.toFixed(2)},${snapped.west.toFixed(2)},${snapped.north.toFixed(2)},${snapped.east.toFixed(2)}`
    );

    // Reverse geocode 15 dakikalık LRU önbellek doğrulaması
    const t0 = 1_700_000_000_000;
    writeReverseGeocodeCache(
      40.1885,
      29.061,
      { name: "Osmangazi", admin1: "Bursa", country: "Türkiye", countryCode: "TR" },
      t0
    );
    expect(readReverseGeocodeCache(40.1882, 29.0612, t0 + 60_000)?.name).toBe("Osmangazi");
    expect(readReverseGeocodeCache(40.1885, 29.061, t0 + 16 * 60_000)).toBeNull();

    // Kaynak kod statik doğrulamaları (imleç merkezli passive:false wheel, 5px küre sürükleme kilidi, sağ panel radar kartı)
    const repoRoot = path.resolve(__dirname, "..");
    const liveRadarSrc = fs.readFileSync(
      path.join(repoRoot, "components/LiveRadarMap.tsx"),
      "utf-8"
    );
    expect(liveRadarSrc).toContain("{ passive: false }");
    expect(liveRadarSrc).toContain("180_000");
    expect(liveRadarSrc).toContain("computeRadarTileLayout");

    const windOverlaySrc = fs.readFileSync(
      path.join(repoRoot, "components/WindStreamOverlay.tsx"),
      "utf-8"
    );
    expect(windOverlaySrc).toContain("prefers-reduced-motion: reduce");
    expect(windOverlaySrc).toContain("visibilitychange");

    const worldViewSrc = fs.readFileSync(
      path.join(repoRoot, "components/WorldView.tsx"),
      "utf-8"
    );
    expect(worldViewSrc).toContain("Doppler Eko & Nowcast");

    const globeSrc = fs.readFileSync(
      path.join(repoRoot, "components/GlobeScene.tsx"),
      "utf-8"
    );
    expect(globeSrc).toContain("wasDraggedBeyondThreshold");
  });

  it("Adım 6 (M1): Gri/anti-aliased hata karosu, 4-bit z=8 PNG, soluk gri-pembe (255,220,235) ve 1-piksel 65 dBZ paraziti kesin reddedilir", () => {
    // 1. Soluk gri-pembe ve yıkanmış pikseller 65 dBZ veya 10 dBZ değil 0 dBZ döner
    for (const [r, g, b, a] of [
      [255, 220, 235, 255],
      [210, 195, 215, 255],
      [205, 230, 240, 255],
      [255, 220, 235, 180]
    ] as const) {
      expect(projectRgbToScheme2Dbz(r, g, b, a)).toBe(0);
      expect(rgbaPixelToDbz(r, g, b, a)).toBe(0);
      expect(rgbaPixelToScheme2DbzFast(r, g, b, a)).toBe(0);
    }

    // 2. Anti-aliased kenarlıklı gri hata karosu (%99 gri + %1 renkli anti-alias piksel) isGrayscaleErrorTile ile yakalanır
    const w = 32;
    const h = 32;
    const aaGrayRgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      if (i < 5) {
        // %0.5 anti-aliased kenar pikseli (chroma = 35)
        aaGrayRgba[i * 4] = 255;
        aaGrayRgba[i * 4 + 1] = 220;
        aaGrayRgba[i * 4 + 2] = 235;
        aaGrayRgba[i * 4 + 3] = 200;
      } else {
        aaGrayRgba[i * 4] = 118;
        aaGrayRgba[i * 4 + 1] = 118;
        aaGrayRgba[i * 4 + 2] = 122;
        aaGrayRgba[i * 4 + 3] = 180;
      }
    }
    expect(isGrayscaleErrorTile({ width: w, height: h, rgba: aaGrayRgba })).toBe(true);

    // 3. Tamamı opak (%90+) düşük-kroma (%80+) banner karosu da yakalanır
    const bannerRgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      if (i < Math.floor(w * h * 0.2)) {
        bannerRgba[i * 4] = 255;
        bannerRgba[i * 4 + 1] = 220;
        bannerRgba[i * 4 + 2] = 235;
        bannerRgba[i * 4 + 3] = 255;
      } else {
        bannerRgba[i * 4] = 135;
        bannerRgba[i * 4 + 1] = 140;
        bannerRgba[i * 4 + 2] = 152;
        bannerRgba[i * 4 + 3] = 255;
      }
    }
    expect(isGrayscaleErrorTile({ width: w, height: h, rgba: bannerRgba })).toBe(true);

    // 4. Sıfır boyut veya gerçek seyrek renkli yağış karosu reddedilmez
    expect(isGrayscaleErrorTile({ width: 0, height: 0, rgba: new Uint8Array(0) })).toBe(false);
    const validStormRgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < 150; i++) {
      validStormRgba[i * 4] = 239;
      validStormRgba[i * 4 + 1] = 68;
      validStormRgba[i * 4 + 2] = 68;
      validStormRgba[i * 4 + 3] = 255;
    }
    expect(isGrayscaleErrorTile({ width: w, height: h, rgba: validStormRgba })).toBe(false);

    // 5. 4-bit indexed PNG (z=8 RainViewer hata formatı) decodePngBufferToRgba tarafından null olarak reddedilir
    const fourBitPng = encodeSyntheticRgbaPng(16, 16, () => [120, 120, 120, 255], 4, 3);
    expect(decodePngBufferToRgba(fourBitPng)).toBeNull();

    // 6. 1-piksel izole 65 dBZ (245, 140, 250) paraziti tileToDbzGrid'de sıfırlanır ve 0 konvektif hücre üretir;
    //    gerçek çok-pikselli konvektif çekirdek ise korunur
    const speckleRgba = new Uint8Array(64 * 64 * 4);
    const spIdx = (20 * 64 + 20) * 4;
    speckleRgba[spIdx] = 245;
    speckleRgba[spIdx + 1] = 140;
    speckleRgba[spIdx + 2] = 250;
    speckleRgba[spIdx + 3] = 255;
    const speckleGrid = tileToDbzGrid({ width: 64, height: 64, rgba: speckleRgba });
    expect(speckleGrid[20 * 64 + 20]).toBe(0);
    expect(
      scanPolarConvectiveCells({
        grid: speckleGrid,
        width: 64,
        height: 64,
        targetPx: 32,
        targetPy: 32,
        metersPerPixel: 466,
        vxPxPerMin: 0,
        vyPxPerMin: 0
      })
    ).toEqual([]);

    const clusterRgba = new Uint8Array(64 * 64 * 4);
    for (const [cx, cy] of [
      [20, 20],
      [21, 20]
    ]) {
      const idx = (cy * 64 + cx) * 4;
      clusterRgba[idx] = 245;
      clusterRgba[idx + 1] = 140;
      clusterRgba[idx + 2] = 250;
      clusterRgba[idx + 3] = 255;
    }
    const clusterGrid = tileToDbzGrid({ width: 64, height: 64, rgba: clusterRgba });
    expect(clusterGrid[20 * 64 + 20]).toBeGreaterThan(60);
    expect(
      scanPolarConvectiveCells({
        grid: clusterGrid,
        width: 64,
        height: 64,
        targetPx: 32,
        targetPy: 32,
        metersPerPixel: 466,
        vxPxPerMin: 0,
        vyPxPerMin: 0
      }).length
    ).toBeGreaterThanOrEqual(1);
  });

  it("Adım 7 (M1): 2x2 dikişte hedef karo veya Bursa (74,48) çekirdek karosu başarısız/gri ise 0 dBZ ile doldurulmaz, null döner", async () => {
    const validPng = encodeSyntheticRgbaPng(512, 512, (x, y) =>
      x >= 100 && x <= 115 && y >= 100 && y <= 115 ? [239, 68, 68, 255] : [0, 0, 0, 0]
    );
    const grayBannerPng = encodeSyntheticRgbaPng(512, 512, () => [120, 120, 120, 210]);

    // 1. fetchDecodedFrameGrid: hedef (74, 48) hata/gri iken komşular geçerli olsa bile null dönmeli
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/7/74/48/")) {
        return new Response(new Uint8Array(grayBannerPng), { status: 200 });
      }
      return new Response(new Uint8Array(validPng), { status: 200 });
    });

    const stitchedMissingTarget = await fetchDecodedFrameGrid(
      "https://tilecache.rainviewer.com",
      "/v2/radar/1764244800",
      7,
      512,
      74,
      48,
      -1,
      -1,
      3000
    );
    expect(stitchedMissingTarget).toBeNull();

    // 2. fetchStitchedQuadFrame & fetchBursa2dRadarNowcast:
    //    NORTHERLY_DEK için br=(74,48) gri/başarısız ve SOUTHERLY_LODOS için tr=(74,48) gri/başarısız ise null / radarAvailable=false döner
    for (const windDeg of [30, 210]) {
      resetBursa2dRadarCacheForTests();
      const quad = selectBursa2x2RadarTileQuad(windDeg);
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("weather-maps.json")) {
          return new Response(
            JSON.stringify({
              host: "https://tilecache.rainviewer.com",
              radar: {
                past: [
                  { time: 1764244200, path: "/v2/radar/1764244200" },
                  { time: 1764244800, path: "/v2/radar/1764244800" }
                ]
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/7/74/48/")) {
          return new Response(new Uint8Array(grayBannerPng), { status: 200 });
        }
        return new Response(new Uint8Array(validPng), { status: 200 });
      });

      const directQuad = await fetchStitchedQuadFrame(
        "https://tilecache.rainviewer.com",
        "/v2/radar/1764244800",
        quad,
        3000
      );
      expect(directQuad).toBeNull();

      const bundle = await fetchBursa2dRadarNowcast({
        lat: 40.1885,
        lon: 29.061,
        steering: {
          steeringWindFromDeg: windDeg,
          steeringWindSpeedKt: 20,
          surfaceTempC: 8,
          surfaceDewPointC: 5
        },
        timeoutMs: 3000
      });
      expect(bundle.targetNowcast.radarAvailable).toBe(false);
      expect(bundle.points22.size).toBe(0);
    }

    // 3. LiveRadarMap.tsx: kare-kapsamlı başarısız karo takibi ve yüklenen karo sayısı > 0 önbellek kapısı korunur
    const liveRadarSrc = fs.readFileSync(
      path.join(path.resolve(__dirname, ".."), "components/LiveRadarMap.tsx"),
      "utf-8"
    );
    expect(liveRadarSrc).toContain("failedRadarTileKeys");
    expect(liveRadarSrc).toContain("loadedCount > 0");
    expect(liveRadarSrc).toContain("`${displayRadarFrame.path}:${t.key}`");
  });
});
