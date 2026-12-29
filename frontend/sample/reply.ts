/** Small helpers for writing a made-up service's answers. */
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
export const text = (body: string, type: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": type, ...headers } });
/** A Google API error, in the shape Google sends. */
export const googleError = (status: number, message: string, reason = status === 401 ? "authError" : status === 403 ? "forbidden" : status === 404 ? "notFound" : "invalidParameter") =>
  json({ error: { code: status, message, errors: [{ message, domain: "global", reason }], status: { 400: "INVALID_ARGUMENT", 401: "UNAUTHENTICATED", 403: "PERMISSION_DENIED", 404: "NOT_FOUND" }[status] ?? "UNKNOWN" } }, status);

export const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * A picture as a data: address, so showing it never makes the browser contact another site. It's a plain
 * landscape: no people, brands or text.
 */
export function picture(seedText: string, width = 640, height = 360): string {
  let h = 0;
  for (let i = 0; i < seedText.length; i += 1) h = (h * 31 + seedText.charCodeAt(i)) >>> 0;
  const skies = ["#cfe3ee", "#f3dcc4", "#d5e6d8", "#e0dcef", "#f0e2d0"], hills = ["#2f6b4a", "#3d5f7c", "#7a5a3a", "#4f6d3c", "#5b4d7a"], a = h % 5, b = (h >> 4) % 5;
  const top = height * (0.35 + ((h >> 8) % 20) / 100), peak = width * (0.25 + ((h >> 12) % 50) / 100), sun = width * (0.15 + ((h >> 16) % 70) / 100);
  const p = (n: number) => Math.round(n);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${skies[a]}"/><circle cx="${p(sun)}" cy="${p(height * 0.22)}" r="${p(height * 0.09)}" fill="#fff7dc"/><path d="M0 ${height}V${p(top + height * 0.2)}L${p(peak)} ${p(top)}L${width} ${p(top + height * 0.3)}V${height}z" fill="${hills[b]}" opacity=".75"/><path d="M0 ${height}V${p(height * 0.8)}Q${p(width / 2)} ${p(height * 0.6)} ${width} ${p(height * 0.85)}V${height}z" fill="${hills[(b + 2) % 5]}"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
