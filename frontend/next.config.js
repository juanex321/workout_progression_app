/** @type {import('next').NextConfig} */

// Which API answers /api/*:
//   API_MODE unset or "python" (default): forward to the FastAPI backend at
//     BACKEND_URL, before Next.js route handlers are considered.
//   API_MODE="next": the route handlers in src/app/api answer, reading the
//     database directly via DATABASE_URL.
// Rolling back from "next" is just unsetting API_MODE and redeploying.
const apiMode = (process.env.API_MODE || "python").trim().toLowerCase();

const backendUrl = (
  process.env.BACKEND_URL || process.env.NEXT_PUBLIC_API_URL || ""
).trim();
const apiBase = (backendUrl || "http://localhost:8000").replace(/\/+$/, "");

const nextConfig = {
  async rewrites() {
    if (apiMode === "next") {
      return [];
    }
    return {
      beforeFiles: [
        {
          source: "/api/:path*",
          destination: `${apiBase}/api/:path*`,
        },
      ],
    };
  },
};

module.exports = nextConfig;
