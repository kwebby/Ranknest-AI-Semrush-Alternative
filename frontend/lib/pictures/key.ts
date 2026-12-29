/**
 * The key for the two routes that fetch something from another website: /api/picture and /api/site-icon.
 *
 * Only the app's own code can make an address those routes accept, because it adds this browser's random
 * key. An address written by an AI, a web page or saved data can't: it doesn't know the key. So even if some
 * page draws one by mistake, nothing is fetched, and a made-up address can't carry private text out.
 *
 * The browser makes the key, keeps it, and puts it in a cookie that only goes to /api. A route accepts a
 * request only when the key in its address matches the cookie. Another website can't read or set either.
 * Cookies don't depend on the port, so the port is in the name: two copies of the app don't clash.
 */
const NAME = "rn_picture_key";
const VALID = /^[0-9a-f]{32}$/;
const cookieName = (port: string) => `${NAME}_${port || "80"}`;

let key: string | null = null;

/** This browser's key, or null on the server, where there isn't one. */
export function pictureKey(): string | null {
  if (typeof window === "undefined") return null;
  if (key) return key;
  try {
    key = window.localStorage.getItem(NAME);
  } catch {
    /* it can't be kept, so there's a new one each time the app opens */
  }
  if (!key || !VALID.test(key)) {
    key = Array.from(window.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    try {
      window.localStorage.setItem(NAME, key);
    } catch {
      /* as above */
    }
  }
  document.cookie = `${cookieName(window.location.port)}=${key}; path=/api; SameSite=Strict; max-age=31536000`;
  return key;
}

/** Adds the key to an address of one of those routes, or gives null on the server. */
export function withKey(address: string): string | null {
  const k = pictureKey();
  return k ? `${address}&k=${k}` : null;
}

/** On the server: whether the app's own code made this request. */
export function hasPictureKey(req: { url: string; headers: Headers }): boolean {
  let sent: string | null, port: string;
  try {
    const url = new URL(req.url);
    sent = url.searchParams.get("k");
    // The port the browser used, which is the one in the cookie's name.
    port = (req.headers.get("host") ?? url.host).replace(/^.*\]/, "").split(":")[1] ?? "";
  } catch {
    return false;
  }
  if (!sent || !VALID.test(sent)) return false;
  const want = `${cookieName(port)}=${sent}`;
  return (req.headers.get("cookie") ?? "").split(/;\s*/).includes(want);
}
