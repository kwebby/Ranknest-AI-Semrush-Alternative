/**
 * What every request to the crawl4ai sidecar (crawler/app.py) carries, wherever in the app it is made.
 *
 * The launcher starts the sidecar with a per-launch token (SIDECAR_TOKEN) and hands this server the
 * same one as CRAWL_SERVICE_TOKEN: the sidecar answers nothing but /health without it, so a web page in
 * any browser on this machine (or a DNS-rebinding one) cannot drive it. The token goes only to a sidecar
 * on this machine, or to the one address the launcher names in CRAWL_SERVICE_TOKEN_FOR: a crawler the
 * user runs elsewhere, with a token they chose for it (compose.yaml does that).
 *
 * (The sidecar also refuses every address that is not public, on every hop: crawler/netguard.py. A
 * site the user chose themselves that runs on their dev box is named to it as `allow_host`, the
 * host lib/http/publicUrl privateHostOf gives.)
 *
 * Server-only.
 */

const THIS_MACHINE = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** `headers`, plus the token when the sidecar at `base` is the one it's meant for. */
export function sidecarHeaders(base: string, headers: Record<string, string> = { "Content-Type": "application/json" }): Record<string, string> {
  const token = process.env.CRAWL_SERVICE_TOKEN;
  if (!token) return headers;
  try {
    const { hostname, origin } = new URL(base);
    return THIS_MACHINE.has(hostname.toLowerCase()) || origin === process.env.CRAWL_SERVICE_TOKEN_FOR ? { ...headers, "X-Sidecar-Token": token } : headers;
  } catch {
    return headers;
  }
}
