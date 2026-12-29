/**
 * Ultra-compact relative time for the Trends feeds ("now", "5m", "3h", "2d").
 *
 * Deliberately terser than lib/gsc/hooks' timeAgo: these labels sit inline in dense
 * card metadata rows next to a publisher name, so anything longer wraps. Past 30 days
 * it falls back to an absolute "Mar 4", since "47d" stops meaning anything.
 *
 * Returns "" (not a placeholder) for missing/unparseable dates so callers can skip
 * rendering the separator dot entirely.
 */

export function timeAgo(iso?: string | null): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  const seconds = Math.max(0, (Date.now() - ms) / 1000);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h`;
  if (seconds < 2592000) return `${Math.round(seconds / 86400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
