/**
 * What's New, the parts that aren't about pixels: filtering the release notes by kind, the time
 * between releases, and the dates. Pure, so it is tested on its own. The notes themselves are in
 * lib/changelog.ts and are always shown exactly as written there.
 */

import type { ChangeKind, Release } from "@/lib/changelog";

export type ReleaseLayout = "timeline" | "reader" | "kinds";
export const RELEASE_LAYOUTS: readonly ReleaseLayout[] = ["timeline", "reader", "kinds"];
export type KindFilter = "all" | ChangeKind;

export const KINDS: { kind: ChangeKind; label: string }[] = [
  { kind: "feature", label: "New" },
  { kind: "improvement", label: "Improved" },
  { kind: "fix", label: "Fixed" },
];

export const plural = (n: number, word: string): string => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

export const countOf = (release: Pick<Release, "changes">, kind: KindFilter): number =>
  kind === "all" ? release.changes.length : release.changes.filter((c) => c.kind === kind).length;

/** The releases with at least one change of this kind, showing only those changes. */
export const releasesWith = (releases: readonly Release[], kind: KindFilter): Release[] =>
  kind === "all" ? [...releases] : releases.map((r) => ({ ...r, changes: r.changes.filter((c) => c.kind === kind) })).filter((r) => r.changes.length > 0);

/** A release date in the viewer's own format. Read as a calendar day, so no time zone shows the day before. */
export function releaseDate(iso: string, parts: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" }): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { ...parts, timeZone: "UTC" });
}

/** Days from the release before this one, or null for the first. `releases` is newest first. */
export function daysSince(releases: readonly Release[], version: string): { days: number; previous: string } | null {
  const i = releases.findIndex((r) => r.version === version);
  const previous = i < 0 ? undefined : releases[i + 1];
  if (!previous) return null;
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  return { days: Math.round(day(releases[i].date) - day(previous.date)), previous: previous.version };
}

/** "3 days after v0.6.1", "Same day as v0.6.1" or "The first release". */
export function gapLabel(releases: readonly Release[], version: string): string {
  const gap = daysSince(releases, version);
  if (!gap) return "The first release";
  return gap.days === 0 ? `Same day as v${gap.previous}` : `${plural(gap.days, "day")} after v${gap.previous}`;
}
