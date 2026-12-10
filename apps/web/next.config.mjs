/** @type {import('next').NextConfig} */
const API = process.env.API_URL || "http://127.0.0.1:4000";
const maxUploadMb = Number(process.env.MAX_FILE_MB ?? 25);
const proxyBodyLimitMb =
  Number.isFinite(maxUploadMb) && maxUploadMb > 0 ? maxUploadMb + 5 : 30;

const nextConfig = {
  reactStrictMode: true,
  // Match the API upload limit; add headroom for multipart fields/boundaries.
  // (Next.js rewrites default to a 10 MB proxied body limit.)
  experimental: {
    middlewareClientMaxBodySize: `${proxyBodyLimitMb}mb`,
  },
  images: { unoptimized: true },
  env: {
    NEXT_PUBLIC_API_URL: API,
  },
  async rewrites() {
    // A Vercel-only frontend cannot reach API processes on Vercel's localhost.
    // Without API_URL, let the catch-all API route return an actionable error.
    if (process.env.VERCEL && !process.env.API_URL) return [];

    return [
      {
        source: "/api/:path*",
        destination: `${API}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
