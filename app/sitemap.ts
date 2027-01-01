import type { MetadataRoute } from "next";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://atmos-meteoroloji.vercel.app";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/world", "/dashboard", "/lab", "/play"].map((path) => ({
    url: `${SITE_URL}${path}`,
    changeFrequency: "hourly",
    priority: path === "/" ? 1 : 0.6
  }));
}
