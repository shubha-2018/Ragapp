import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: { unoptimized: true },

  // The Express API is mounted inside this Next app (src/pages/api/[...path]).
  // It lives in the sibling workspace, so allow importing outside the app dir
  // and trace files from the repository root when bundling a deployment.
  experimental: { externalDir: true },
  outputFileTracingRoot: path.resolve(here, "../.."),

  // Keep packages with native binaries / large wasm payloads outside the
  // webpack bundle so they load normally at runtime. On Vercel the app runs
  // with DATABASE_URL + EMBEDDINGS_PROVIDER=hash, so the embedded Postgres
  // engine and the model runtime are traced but never loaded.
  serverExternalPackages: [
    "pg",
    "express",
    "multer",
    "pdfjs-dist",
    "@electric-sql/pglite",
    "@huggingface/transformers",
    "bcryptjs",
  ],
};

export default nextConfig;
