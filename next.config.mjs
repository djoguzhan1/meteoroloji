/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self)" },
          // Content-Security-Policy is set per request in proxy.ts (nonce-based).
        ]
      }
    ];
  },
  experimental: {
    optimizePackageImports: ["lucide-react"],
    turbopackUseSystemTlsCerts: true
  }
};

export default nextConfig;
