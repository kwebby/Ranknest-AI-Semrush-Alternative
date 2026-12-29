/**
 * Is this href a page path on the app's own origin? Every "open it in place" decision asks this
 * before an href from a model's answer, a web page or saved data reaches the router or the window.
 *
 * `startsWith("/") && !startsWith("//")` is not enough. The URL parser drops tabs and newlines
 * anywhere and reads a backslash as a slash, so "/\evil.example/x", "/<TAB>/evil.example" and
 * "/<LF>/evil.example" all resolve to //evil.example. The router then hard-navigates there, and
 * another site could pass for the app. So:
 *
 *  - no backslash, control character or whitespace anywhere. A real app href is already encoded
 *    ("%20", "%5C"), so this costs nothing; a literal space in a query is refused with the rest;
 *  - one leading slash, not two;
 *  - and resolved against a stand-in origin it must stay on that origin, with a path that does not
 *    itself start with "//" ("/.//evil.example" resolves to the path "//evil.example", which any
 *    code that re-serialises `pathname` would hand on as a protocol-relative URL).
 *
 * Pure and dependency-free, so client components, server code and the agent protocol share it.
 */
const UNSAFE_CHAR = /[\\\u0000-\u001f\u007f\s]/;
const PROBE_ORIGIN = "http://app.invalid";

export function isAppPath(href: unknown): href is string {
  if (typeof href !== "string" || !href.startsWith("/") || href.startsWith("//")) return false;
  if (UNSAFE_CHAR.test(href)) return false;
  try {
    const url = new URL(href, PROBE_ORIGIN);
    return url.origin === PROBE_ORIGIN && !url.pathname.startsWith("//");
  } catch {
    return false;
  }
}
