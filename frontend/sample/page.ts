/**
 * What the browser is told about demo mode, on every response the server sends:
 *
 * - A strict content security policy, so a page can't load a picture, font or script from a real website either. It
 *   takes the place of the app's usual one (next.config.ts). A route with a policy of its own keeps that.
 * - A "demo" entry in Server-Timing, which components/v2/SampleLinks.tsx reads. Most pages are built ahead of time, the
 *   same for the normal app and the demo, so they can't say it themselves.
 */
import type http from "node:http";

/** The policy next.config.ts sends with nearly every response. A test keeps them equal. */
export const APP_CSP = "frame-ancestors 'none'";
/** Next's own scripts are inline. In development, it also evaluates code and keeps a web socket open. */
export const demoCsp = (dev = process.env.NODE_ENV !== "production"): string => [
  "default-src 'self'", `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${dev ? " 'unsafe-eval'" : ""}`, "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "media-src 'self' data: blob:", "font-src 'self' data:", `connect-src 'self' data: blob:${dev ? " ws:" : ""}`,
  "worker-src 'self' blob:", "frame-src 'self' data: blob:", "object-src 'none'", "base-uri 'self'", "form-action 'self'", APP_CSP,
].join("; ");
export const DEMO_TIMING = "demo";

export function markResponse(res: http.ServerResponse): void {
  const set = res.setHeader;
  res.setHeader = function (this: http.ServerResponse, name: string, value: number | string | readonly string[]) {
    const usual = name.toLowerCase() === "content-security-policy" && String(value) === APP_CSP;
    return set.call(this, name, usual ? demoCsp() : value);
  } as typeof res.setHeader;
  res.setHeader("Server-Timing", DEMO_TIMING);
}
