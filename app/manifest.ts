import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ATMOS Hava",
    short_name: "ATMOS",
    start_url: "/",
    display: "standalone",
    background_color: "#050912",
    theme_color: "#050912",
    lang: "tr",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }]
  };
}
