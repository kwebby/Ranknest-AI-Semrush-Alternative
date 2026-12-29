"use client";

/**
 * Small parts of the Reviews page: how numbers, dates and waits are written, the stars of one review, the
 * reviewer's letter, and search highlighting. Review text and names are untrusted: they're only ever text.
 */

import { Fragment, useSyncExternalStore } from "react";
import { Star } from "lucide-react";

export const pct = (v: number | null | undefined): string => (v == null ? "—" : `${Math.round(v * 100)}%`);
export const count = (n: number): string => n.toLocaleString("en-US");
export const plural = (n: number, one: string, many = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;

/** "Nov 20, 2026". */
export function dateOf(iso: string | null | undefined): string {
  if (!iso) return "No date";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "No date" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** "Nov 2026" for "2026-11". */
export function monthName(key: string): string {
  const d = new Date(`${key}-01T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** A wait in hours, as people say it. */
export function waitOf(hours: number | null): string {
  if (hours === null) return "—";
  if (hours < 1) return "Under an hour";
  if (hours < 48) return `${Math.round(hours)} h`;
  const days = Math.round(hours / 24);
  return days < 60 ? `${days} days` : `${Math.round(days / 30)} months`;
}

/** Months as people say them, or what null and 0 mean here. */
export function monthsOf(m: number | null, never = "Not at this pace"): string {
  if (m === null || !Number.isFinite(m)) return never;
  if (m <= 0) return "Already there";
  if (m < 1) return "Under a month";
  if (m < 24) return plural(Math.ceil(m), "month");
  return `About ${(m / 12).toFixed(1)} years`;
}

/** Whole days since; under a day is "Today". */
export const daysAgo = (d: number | null): string => (d === null ? "—" : d === 0 ? "Today" : d === 1 ? "1 day ago" : `${count(d)} days ago`);

/** The first letter of a name, for the avatar (no pictures are ever loaded). */
export function initialOf(name: string | null): string {
  const first = Array.from((name ?? "").replace(/[^\p{L}\p{N}]/gu, ""))[0];
  return first ? first.toLocaleUpperCase() : "?";
}

/** Five stars, filled up to the rating. The words are for screen readers; the stars are decoration. */
export function StarMarks({ rating, className = "" }: { rating: number | null; className?: string }) {
  if (rating === null) return <span className={`text-[11px] text-ink2 ${className}`}>No rating</span>;
  const full = Math.round(rating);
  return (
    <span className={`inline-flex items-center gap-px ${className}`}>
      <span className="sr-only">{`${rating} out of 5 stars`}</span>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} aria-hidden className={`size-3 ${i <= full ? "fill-current text-mid" : "text-line2"}`} />
      ))}
    </span>
  );
}

/** "4★" for chips and table cells, with the word for screen readers. */
export const StarsWord = ({ n }: { n: number }) => (
  <>
    <span aria-hidden>{n}★</span>
    <span className="sr-only">{n === 1 ? "1 star" : `${n} stars`}</span>
  </>
);

/** The text with every match of the search marked. Matching ignores case; the text stays text. */
export function Marked({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return <>{text}</>;
  const lower = text.toLowerCase();
  // toLowerCase can change a string's length for a few letters; then nothing is marked rather than the wrong part.
  if (lower.length !== text.length) return <>{text}</>;
  const parts: { s: string; hit: boolean }[] = [];
  let at = 0;
  for (let i = lower.indexOf(q); i >= 0 && parts.length < 200; i = lower.indexOf(q, i + q.length)) {
    if (i > at) parts.push({ s: text.slice(at, i), hit: false });
    parts.push({ s: text.slice(i, i + q.length), hit: true });
    at = i + q.length;
  }
  if (at < text.length) parts.push({ s: text.slice(at), hit: false });
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-sm bg-tint px-px text-ink">
            {p.s}
          </mark>
        ) : (
          <Fragment key={i}>{p.s}</Fragment>
        ),
      )}
    </>
  );
}

const SHORT = "(max-height: 760px)";
/** A short window (980×640 and the like): the page's top is laid out compactly so a chart shows above the toolbar. */
export function useShort(): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = window.matchMedia?.(SHORT);
      m?.addEventListener("change", on);
      return () => m?.removeEventListener("change", on);
    },
    () => !!window.matchMedia?.(SHORT).matches,
    () => false,
  );
}

/** Whether the window is at least `px` wide (false on the server and in the first render). */
export function useWide(px: number): boolean {
  const query = `(min-width: ${px}px)`;
  return useSyncExternalStore(
    (on) => {
      const m = window.matchMedia?.(query);
      m?.addEventListener("change", on);
      return () => m?.removeEventListener("change", on);
    },
    () => !!window.matchMedia?.(query).matches,
    () => true,
  );
}
