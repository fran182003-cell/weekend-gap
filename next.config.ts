import type { NextConfig } from "next";

// Security headers (security review B2). The CSP is the strictest that this app runs with: Next.js inlines its
// bootstrap scripts and styles (no nonce: the pages are cached and prerendered), so `'unsafe-inline'` stays for
// scripts and styles; nothing is loaded from another origin. The browser never calls an API or a mainnet RPC (wallet
// reads go through /api/wallet); its only outside connection is the public Solana devnet RPC of the optional paper
// ticket (C2, lib/solana/paperTicket.ts: a memo signed on devnet, read back on devnet). Wallet icons are data: URIs,
// and the app cannot be framed (clickjacking).

// = DEVNET_RPC_URL of lib/solana/paperTicket.ts (kept literal here; tests/unit/paperTicket.test.ts checks they match).
const DEVNET_RPC_URL = "https://api.devnet.solana.com";
const isDev = process.env.NODE_ENV !== "production";

const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' ${DEVNET_RPC_URL}${isDev ? " ws: wss:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS: { key: string; value: string }[] = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];

const nextConfig: NextConfig = {
  // No "X-Powered-By: Next.js" header (security review I1).
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  /* config options here */
  cacheComponents: true,
  // The recorded snapshot is read at runtime from SNAPSHOT_DIR (lib/data/snapshot.ts): ship it with the server code.
  outputFileTracingIncludes: {
    "/*": ["./data/snapshot/**/*"],
    "/api/**/*": ["./data/snapshot/**/*"],
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
