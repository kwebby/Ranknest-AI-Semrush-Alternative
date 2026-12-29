/**
 * The Knowledge Base page's sums: which part of the site each page is in, and where the map's boxes go.
 * No React here, so the tests load it as it is.
 */

export interface SectionPage {
  url: string;
  chunkCount: number;
}

export interface KbSection<P extends SectionPage = SectionPage> {
  /** "/blog", "shop.example.com", TOP or OTHER. */
  name: string;
  pages: P[];
  chunks: number;
}

export const TOP = "Top-level pages";
export const OTHER = "Other sites";

/** A property's own host: "sc-domain:example.com" and "https://www.example.com/blog/" are both "example.com". */
export const propertyHost = (property: string): string =>
  property
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .replace(/^www\./, "")
    .toLowerCase();

const read = (url: string): { host: string; parts: string[] } | null => {
  try {
    const u = new URL(url);
    return { host: u.hostname.replace(/^www\./, "").toLowerCase(), parts: u.pathname.split("/").filter(Boolean) };
  } catch {
    return null;
  }
};

/** A page's path on its own site, as a user would read it: "/blog/first-post", or the address when it can't be read. */
export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

/**
 * The parts of a site, biggest (by chunks) first: the first folder, a subdomain by its name, and
 * pages straight under the home page together. "/blog" itself is in "/blog" when that has pages.
 * Pages from other sites (added as sources) are together, last.
 */
export function sectionsOf<P extends SectionPage>(pages: readonly P[], property: string): KbSection<P>[] {
  const home = propertyHost(property);
  const parsed = pages.map((page) => ({ page, at: read(page.url) }));
  const folders = new Set(parsed.flatMap(({ at }) => (at && at.host === home && at.parts.length > 1 ? [at.parts[0]] : [])));
  const all = new Map<string, KbSection<P>>();
  for (const { page, at } of parsed) {
    const name =
      !at || (at.host !== home && !at.host.endsWith(`.${home}`))
        ? OTHER
        : at.host !== home
          ? at.host
          : at.parts.length && folders.has(at.parts[0])
            ? `/${at.parts[0]}`
            : TOP;
    const section = all.get(name) ?? { name, pages: [], chunks: 0 };
    section.pages.push(page);
    section.chunks += page.chunkCount;
    all.set(name, section);
  }
  return [...all.values()].sort((a, b) => Number(a.name === OTHER) - Number(b.name === OTHER) || b.chunks - a.chunks || a.name.localeCompare(b.name));
}

export interface Box<T> {
  item: T;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A treemap (squarified, so boxes stay close to square). Every box is as big as its value, and at least a little. */
export function treemap<T>(items: readonly T[], value: (item: T) => number, width: number, height: number): Box<T>[] {
  const out: Box<T>[] = [];
  // A page with no chunks still gets a small box, so it can be seen and picked.
  let left = items.map((item) => ({ item, v: Math.max(value(item), 0.25) })).sort((a, b) => b.v - a.v);
  if (!left.length || !(width > 0) || !(height > 0)) return out;
  const scale = (width * height) / left.reduce((sum, n) => sum + n.v, 0);
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  while (left.length) {
    const side = Math.min(w, h);
    let row: number[] = [];
    let total = 0;
    let best = Infinity;
    while (row.length < left.length) {
      const next = [...row, left[row.length].v * scale];
      const sum = total + next[next.length - 1];
      const worst = Math.max(...next.map((a) => Math.max((side * side * a) / (sum * sum), (sum * sum) / (side * side * a))));
      if (worst > best) break;
      row = next;
      total = sum;
      best = worst;
    }
    const thick = total / side;
    const across = w >= h;
    let at = 0;
    row.forEach((area, i) => {
      const length = area / thick;
      out.push({ item: left[i].item, x: across ? x : x + at, y: across ? y + at : y, w: across ? thick : length, h: across ? length : thick });
      at += length;
    });
    if (across) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    left = left.slice(row.length);
  }
  return out;
}

/** 0 to 4: where `value` is between the smallest and the biggest. All the same is the middle, so nothing looks low. */
export function heatLevel(value: number, min: number, max: number): number {
  if (!(max > min)) return 2;
  return Math.max(0, Math.min(4, Math.floor(((value - min) / (max - min)) * 5)));
}
