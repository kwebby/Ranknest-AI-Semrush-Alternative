import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

/**
 * Routes that send a Content-Security-Policy of their own: a sandbox for the document or file they
 * serve. Next sets the headers() below on the response BEFORE a route runs and then drops the
 * route's own header of the same name (server/send-response: "only append the header if it is not
 * present"), so a CSP from here would replace theirs and lift their sandbox. They are left out of
 * the CSP rule; each sets what it needs (frame-ancestors included where a frame may show it). A new
 * route that sends a CSP belongs in this list.
 */
const OWN_CSP = ["api/reports/render/", "api/library/file", "api/reports/brand/logo", "api/carousels/file", "api/thumbs/file", "api/site-icon", "api/picture", "api/local/tile"];
/** The report render route also sends X-Frame-Options: SAMEORIGIN (an in-app preview frame), which DENY would replace. */
const OWN_FRAME_OPTIONS = ["api/reports/render/"];

/** A headers() source for every path except those under `prefixes` (path-to-regexp, as Next reads it). */
const allExcept = (prefixes: string[]): string => `/:path((?!${prefixes.join("|")}).*)`;

const nextConfig: NextConfig = {
  // A self-contained server in .next/standalone, so the launcher starts it without the development packages.
  output: "standalone",

  // Pin the trace root to THIS directory. There's a package.json one level up, so without this Next treats the
  // repository as a monorepo and puts the server in .next/standalone/frontend/, where the launcher doesn't look.
  outputFileTracingRoot: dirname(fileURLToPath(import.meta.url)),
  // Keep the source out of .next/standalone. Next traces the whole project for many routes, but the compiled app in
  // .next is all that runs.
  outputFileTracingExcludes: {
    "/**": [
      "./app/**/*", "./components/**/*", "./lib/**/*", "./types/**/*", "./docs/**/*", "./scripts/**/*", "./sample/**/*", "./*.md", "./*.ts", "./*.mjs",
      "./.audit-*", "./.gitignore", "./tsconfig*", "./package-lock.json",
    ],
  },

  // Next only brings along the parts of sharp that it uses itself. lib/flow/raster.ts loads the other form of it.
  outputFileTracingIncludes: { "/**": ["./node_modules/sharp/dist/*.mjs", "./node_modules/@img/colour/**/*"] },

  // PGlite ships WASM and other files it loads itself, so it must stay external, not be bundled, or the built server
  // can't load its Postgres and pgvector binaries.
  serverExternalPackages: ["@electric-sql/pglite", "@electric-sql/pglite-pgvector"],

  // Brand Voice used to be called Brand Brain, so its old address still leads to the page.
  async redirects() {
    return [{ source: "/brand-brain", destination: "/brand-voice", permanent: true }];
  },

  // No other site may frame the app (a framed page can be steered into clicks: clickjacking), and no
  // response is sniffed into a type it was not served as (an upload that is really HTML stays what
  // its extension says). In-app frames are srcdoc (the Flow print frame, the brand preview), which
  // these do not touch. There is no script CSP: Next's inline bootstrap scripts would need nonces
  // threaded through every page first, and getting that wrong blanks the app. Demo mode swaps the
  // Content-Security-Policy below for a stricter one as it's sent (sample/page.ts).
  async headers() {
    return [
      { source: "/:path*", headers: [{ key: "X-Content-Type-Options", value: "nosniff" }, { key: "X-DNS-Prefetch-Control", value: "off" }, { key: "Referrer-Policy", value: "same-origin" }] },
      { source: allExcept(OWN_FRAME_OPTIONS), headers: [{ key: "X-Frame-Options", value: "DENY" }] },
      { source: allExcept(OWN_CSP), headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
    ];
  },
};

export default nextConfig;
