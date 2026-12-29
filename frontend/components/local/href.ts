/** Local tool addresses. A plain module (no "use client"), so server pages can call it too. */

export const LOCAL_BASE = "/local";

/** A Local tool's address for one business, plus any extra parameters (e.g. { keyword }). */
export function businessHref(id: string, section = "", params: Record<string, string> = {}): string {
  const q = new URLSearchParams({ business: id, ...params });
  return `${LOCAL_BASE}/${section || "overview"}?${q.toString()}`;
}
