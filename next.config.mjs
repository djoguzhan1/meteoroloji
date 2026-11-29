/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    optimizePackageImports: ["lucide-react"],
    turbopackUseSystemTlsCerts: true
  }
};

export default nextConfig;
