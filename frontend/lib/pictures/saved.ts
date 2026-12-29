/**
 * The app's own pictures: saved files, and the picture files that come with it. Nothing here contacts
 * another site, spends anything or changes anything. Safe in the browser and on the server.
 */

/** Routes that only send back a saved file. Matched exactly. Add one only if its GET does nothing else. */
export const FILE_ROUTES = ["/api/carousels/file", "/api/carousels/img", "/api/library/file", "/api/thumbs/file", "/api/reports/brand/logo"] as const;

/** A picture file that comes with the app, such as /brand-icons/x.svg. Never anything under /api, and no encoded character but a space. */
const COMES_WITH_APP = /^\/(?!api(?:\/|$))(?:[\w.@-]|%20|\/(?!\/))+\.(?:png|jpe?g|gif|webp|avif|svg|ico)$/i;
const THIS_MAC = /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;
/** A backslash or a control character: browsers read "/\host" as "//host", and drop tabs and new lines. */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\\\u0000-\u001f\u007f]/;

const here = () => (typeof window === "undefined" ? "http://app.invalid" : window.location.origin);

/**
 * One of the app's own pictures, as a path to load it from, or null. Load what this returns, never the
 * address it was given.
 *
 * The address is checked as the browser will read it, not as it's written. "/./api/cron",
 * "/%2e%2e/api/cron" and "/api/library/file/../../cron" are all /api/cron, and an <img> there would run it.
 *
 * An upload saved with the app's full address ("http://localhost:7171/api/…") becomes its path, which
 * still works when the app's port changes.
 */
export function savedPicture(address: string | null | undefined, origin: string = here()): string | null {
  const raw = (address ?? "").trim();
  if (UNSAFE.test(raw) || !/^(?:\/(?!\/)|https?:\/\/)/i.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return null;
  }
  if (url.username || url.password || !/^https?:$/.test(url.protocol)) return null;
  if (url.origin !== origin && !THIS_MAC.test(url.host)) return null;
  // An exact match, so an encoded character, a double slash or different capitals never reach a route.
  const isFile = (FILE_ROUTES as readonly string[]).includes(url.pathname) || COMES_WITH_APP.test(url.pathname);
  return isFile ? url.pathname + url.search : null;
}
