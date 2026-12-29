"use client";

import { Fragment, memo, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { isAppPath } from "@/lib/http/appPath";
import { ExternalLink } from "lucide-react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { splitTotalRows } from "@/components/ui/tableSort";
import { IconText, SiteIcon } from "@/components/v2/SiteIcon";
import { savedPicture } from "@/lib/pictures/saved";
import { pictureUrl } from "@/lib/pictures/url";
import { splitSites } from "@/lib/site-icons/host";

/**
 * The tiny markdown renderer the assistant answers are drawn with.
 *
 * Deliberately hand-rolled instead of a markdown library: the streamed text is
 * re-rendered on every token, so parsing has to be cheap and never throw on a
 * half-written table / code fence. Unclosed constructs simply render as text.
 *
 * Links: a page of this app ("/flow/12", "/seo/audit/<id>", "/library/item/7") is opened in
 * place through the router — never target=_blank, which would open a second
 * window with no shell around the page. A Library file ("/api/library/file?…") downloads rather
 * than replacing the app with the raw file. Other sites still open outside, as before.
 *
 * Images: `images="local"` (AI chat) draws only the app's own files and inline data; a picture
 * from another site becomes a plain link. An <img> is fetched the moment it renders, with no
 * click — so a model that has just read the user's Brain or Search Console could otherwise send
 * it to any server inside an image URL, and a broken one hides itself, so nobody would see it.
 * Surfaces that show other sites' pictures on purpose (the SERP's AI answer thumbnails) keep the
 * default, "any".
 *
 * Long unbroken strings (a URL's query, a token) wrap anywhere instead of running out of the
 * answer; tables keep their columns and scroll in their own box instead.
 */

const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const UL_RE = /^\s*[-*+]\s+(.*)$/;
const OL_RE = /^\s*\d+[.)]\s+(.*)$/;
const TABLE_DIVIDER_RE = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/;
/** A checklist item ("- [ ] step", "- [x] done"): a plan card's steps, a planner checklist. */
const TASK_RE = /^\[( |x|X)\]\s+(.*)$/;

/**
 * Inline constructs, in priority order — images and `[[n]]` citations MUST precede the
 * generic link alternative or the plain-link branch eats them first.
 *
 * Google's AI answers add three shapes a normal renderer never sees: `![](url)` with an
 * empty alt, `[[3]](url)` numbered citations (the inner `]` used to break the old
 * `[^\]]+` link pattern), and `[](url)` anchors with no text at all.
 */
const INLINE_RE =
  /(`[^`]+`)|(!\[[^\]]*\]\([^)\s]+\))|(\[\[\d+\]\]\([^)\s]+\))|(\[[^\]]*\]\([^)\s]+\))|(\*\*[^*]+\*\*)|(__[^_]+__)|(~~[^~]+~~)|(\*[^*\n]+\*)|(_[^_\n]+_)|(https?:\/\/[^\s)\]]+)/;

/** What we know about a cited URL, so a citation can show a real title on hover. */
export interface CitationSource {
  title: string;
  domain: string;
  source?: string;
}

export const citationKey = (url: string): string => url.trim().replace(/\/+$/, "").toLowerCase();

/**
 * A numbered citation with a hover card: favicon, title, full URL.
 *
 * The card is FIXED-positioned off the trigger's rect rather than absolutely positioned,
 * because callers routinely render this inside a scroll box (`overflow-y-auto`) that
 * would otherwise clip it.
 */
function CitationChip({ n, href, meta }: { n: string; href: string; meta?: CitationSource }) {
  const [box, setBox] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLAnchorElement>(null);

  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setBox({ left: r.left + r.width / 2, top: r.top });
  };

  let host = meta?.domain ?? "";
  if (!host) {
    try {
      host = new URL(href).hostname;
    } catch {
      host = href;
    }
  }

  return (
    <>
      <a
        ref={ref}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onMouseEnter={show}
        onMouseLeave={() => setBox(null)}
        onFocus={show}
        onBlur={() => setBox(null)}
        className="mx-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded border border-line2 px-1 align-super text-[11px] font-medium leading-none text-ink2 transition-colors hover:border-acc hover:text-acc-ink"
      >
        {n}
      </a>
      {box && (
        <span
          role="tooltip"
          style={{ left: box.left, top: box.top - 8 }}
          className="pointer-events-none fixed z-[60] w-72 -translate-x-1/2 -translate-y-full rounded-[10px] border border-line2 bg-panel p-2.5 text-left shadow-xl"
        >
          <span className="flex items-start gap-2">
            {/* An AI chose this host, so asking that site for its icon could carry a message out
                in the name. Only an icon the app already has is shown, otherwise the letter. */}
            <SiteIcon site={host} untrusted className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold leading-4 text-ink">
                {meta?.title || meta?.source || host}
              </span>
              <span className="mt-0.5 block break-all text-[11px] leading-4 text-ink2">
                {href}
              </span>
            </span>
          </span>
        </span>
      )}
    </>
  );
}

const HEADING_CLASSES = [
  "",
  "text-[16px] font-semibold leading-[22px]",
  "text-[14px] font-semibold leading-5",
  "text-[13px] font-semibold leading-5",
  "text-xs font-semibold leading-4",
];

/**
 * How a link in an answer should open — exported for the tests. Only a real app path opens in place:
 * "/\evil.example" starts with one slash and still leaves the app (isAppPath says why).
 */
export function linkMode(href: string): "page" | "download" | "external" {
  const h = href.trim();
  if (!isAppPath(h)) return "external";
  if (h.startsWith("/api/library/file")) return "download";
  return h.startsWith("/api/") ? "external" : "page";
}

// green-700 in light mode: the brand green is 2:1 on the answer bubble; dark mode keeps it.
const LINK_CLASS =
  "font-medium text-green-700 underline decoration-primary/40 underline-offset-2 hover:decoration-primary dark:text-primary";

/** Which images an answer may load by itself: "any" URL, or only the app's own ("local"). */
export type ImagePolicy = "any" | "local";

const DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;

/**
 * The address to load an image from under a policy, or null when it may not load. Draw this, never the
 * address in the text. "local" loads only the app's own files and inline pictures. It's checked as the
 * browser will read it (lib/pictures/saved): "/./api/cron" is /api/cron, and an <img> there would run it.
 */
export function imageSource(src: string, policy: ImagePolicy = "any"): string | null {
  if (policy === "any") return pictureUrl(src);
  const s = src.trim();
  return DATA_IMAGE_RE.test(s) ? s : savedPicture(s);
}

/** Whether an image source may load under a policy — exported for the tests. */
export const imageAllowed = (src: string, policy: ImagePolicy = "any"): boolean => policy === "any" || imageSource(src, policy) !== null;

/** How an image that may not load is named in its link: its alt text, else the site it is on. */
function imageLinkText(alt: string, src: string): string {
  if (alt.trim()) return alt.trim();
  try {
    return `Image on ${new URL(src).hostname}`;
  } catch {
    return "Image";
  }
}

function PageLink({ href, children, label }: { href: string; children: ReactNode; label?: string }) {
  const router = useRouter();
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    // Something above (the mini chat's own router hand-off) already took it, or the user
    // asked for the browser's own behaviour with a modifier.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    router.push(href);
  };
  return (
    <a href={href} onClick={go} className={LINK_CLASS} aria-label={label} title={label}>
      {children}
    </a>
  );
}

/**
 * Whether an outside link may be a link at all — exported for the tests. Only web and mail
 * addresses ("//host" is the web too); "javascript:", "data:", "file:" and the like come from a
 * model or a page, never from a source worth opening, so their text is shown without a link.
 */
export function externalLinkAllowed(href: string): boolean {
  return /^(?:https?:|mailto:|\/\/)/i.test(href.trim());
}

/** `label` names a link whose content is only an icon (a table header's link beside its sort button). */
function MdLink({ href, children, label }: { href: string; children: ReactNode; label?: string }) {
  const mode = linkMode(href);
  if (mode === "external" && !externalLinkAllowed(href)) return label ? null : <span>{children}</span>;
  if (mode === "page") return <PageLink href={href} label={label}>{children}</PageLink>;
  if (mode === "download")
    return (
      <a href={/[?&]download=1(?:&|$)/.test(href) ? href : `${href}&download=1`} download className={LINK_CLASS} aria-label={label} title={label}>
        {children}
      </a>
    );
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS} aria-label={label} title={label}>
      {/* Only an icon the app already has, or the letter: an AI may have written this address. */}
      {label ? children : <IconText site={href} untrusted wrap={false}>{children}</IconText>}
    </a>
  );
}

/**
 * Google's shopping links carry their screen-reader label inside the visible link text
 * ("Kelmio Court Go to product viewer dialog for this item."), which turns a
 * table cell into a paragraph. That is interface chrome, not content, so it is trimmed.
 */
const LABEL_NOISE = /\s*(?:Go to product viewer dialog for this item\.?|Opens in a new tab\.?)/gi;
/** Applied once to the whole document — the phrase shows up in bold runs as well as links. */
const stripLabelNoise = (text: string): string => text.replace(LABEL_NOISE, "");

interface InlineOpts {
  cites?: Map<string, CitationSource>;
  images: ImagePolicy;
  /** Inside a link's text: no links of its own (an <a> in an <a> is invalid HTML — "[https://x](https://x)"). */
  inLink?: boolean;
}

/** Bold / italic / strike / code / images / citations / links / bare URLs, recursively. */
function inline(text: string, o: InlineOpts): ReactNode[] {
  const cites = o.cites;
  const out: ReactNode[] = [];
  // Plain text, with an icon before each website it names: only one the app already has, or the letter,
  // because an AI may have written it. A link has its own icon.
  const pushText = (plain: string) => {
    if (o.inLink || !/[a-z0-9]\.[a-z]{2}/i.test(plain)) {
      out.push(plain);
      return;
    }
    for (const part of splitSites(plain)) {
      out.push(
        part.host ? (
          <IconText key={key++} site={part.host} untrusted wrap={false}>
            {part.text}
          </IconText>
        ) : (
          part.text
        ),
      );
    }
  };
  // Anchors with no text carry no information; in AI answers each one duplicates the
  // [[n]] citation that immediately follows it.
  let rest = text.replace(/(?<!!)\[\]\([^)\s]+\)/g, "");
  let key = 0;

  while (rest) {
    const m = INLINE_RE.exec(rest);
    if (!m) {
      pushText(rest);
      break;
    }
    if (m.index > 0) pushText(rest.slice(0, m.index));
    const token = m[0];

    if (token.startsWith("![")) {
      const img = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(token);
      if (img && !imageAllowed(img[2], o.images)) {
        const label = imageLinkText(img[1], img[2]);
        out.push(
          o.inLink ? (
            label
          ) : (
            <MdLink key={key++} href={img[2]}>
              {label}
            </MdLink>
          ),
        );
      } else if (img) {
        out.push(
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={key++}
            // The checked address. One on the web comes through the app, so this page never contacts another site.
            src={imageSource(img[2], o.images) ?? undefined}
            alt={img[1]}
            loading="lazy"
            // Google's answer thumbnails expire; a dead one should vanish, not leave a
            // broken-image glyph mid-sentence.
            onError={(e) => {
              e.currentTarget.style.display = "none";
            }}
            className="my-1 inline-block h-14 w-14 rounded-lg border border-line object-cover align-middle"
          />,
        );
      } else {
        out.push(token);
      }
    } else if (token.startsWith("[[")) {
      const n = token.slice(2, token.indexOf("]]"));
      const href = token.slice(token.indexOf("](") + 2, -1);
      out.push(
        o.inLink ? (
          `[${n}]`
        ) : (
          <CitationChip key={key++} n={n} href={href} meta={cites?.get(citationKey(href))} />
        ),
      );
    } else if (token.startsWith("~~")) {
      out.push(
        <s key={key++} className="opacity-70">
          {inline(token.slice(2, -2), o)}
        </s>,
      );
    } else if (token.startsWith("`")) {
      out.push(
        <code
          key={key++}
          className="rounded bg-raise px-1 py-px font-mono text-[0.92em] text-ink"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      if (link && o.inLink) {
        out.push(<Fragment key={key++}>{inline(link[1], o)}</Fragment>);
      } else if (link) {
        out.push(
          <MdLink key={key++} href={link[2]}>
            {inline(link[1], { ...o, inLink: true })}
          </MdLink>,
        );
      } else {
        out.push(token);
      }
    } else if (token.startsWith("**") || token.startsWith("__")) {
      out.push(
        <strong key={key++} className="font-bold">
          {inline(token.slice(2, -2), o)}
        </strong>,
      );
    } else if (token.startsWith("*") || token.startsWith("_")) {
      out.push(
        <em key={key++} className="italic">
          {inline(token.slice(1, -1), o)}
        </em>,
      );
    } else if (o.inLink) {
      // A bare URL in a link's text is the text, not a second link.
      out.push(token);
    } else {
      out.push(
        <MdLink key={key++} href={token}>
          {token}
        </MdLink>,
      );
    }

    rest = rest.slice(m.index + token.length);
  }

  return out;
}

/** A cell as it reads, for sorting: link text without its URL, no emphasis or code marks. */
const plainCell = (cell: string): string =>
  cell
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .trim();

/** The links a header cell carries — markdown links, citations, bare URLs — as [text, href]. */
const HEADER_LINK_RE = /\[\[(\d+)\]\]\(([^)\s]+)\)|(?<!!)\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()|]+)/g;
const headerLinks = (cell: string): [string, string][] =>
  [...cell.matchAll(HEADER_LINK_RE)].map((m) =>
    m[2] ? [`source ${m[1]}`, m[2]] : m[4] ? [plainCell(m[3]), m[4]] : [m[5], m[5]],
  );

/** A number as a cell shows it: "1,204", "$4.50", "+12%", "~3.2k", "4.5 s". */
const NUMBER_RE = /^[~≈<>≤≥]?\s?[-+−]?\s?[$€£₹¥]?\s?\d[\d.,\s]*(?:%|[kmb]|ms|s|x|pts?)?$/i;
const isNumber = (cell: string): boolean => cell.length <= 24 && NUMBER_RE.test(cell);
/** Whether a column holds only numbers (empty cells and dashes aside), so it lines up on the right. */
export function numberColumn(cells: string[]): boolean {
  const filled = cells.map(plainCell).filter((c) => c && !/^(?:[-–—]|n\/a)$/i.test(c));
  return filled.length > 0 && filled.every(isNumber);
}

/**
 * A table in an answer; its headers sort the rows by what each cell reads ("12%", "1.2k", dates).
 * The header text is the sort button, so a link in it moves beside the button as its own small
 * link (a button cannot hold one); a blank header is announced as "Column N"; a closing "Total"
 * row stays at the bottom.
 */
function MdTable({ head, body, o }: { head: string[]; body: string[][]; o: InlineOpts }) {
  const columns = useMemo(() => {
    const out: SortColumns<string[]> = {};
    head.forEach((_, ci) => (out[ci] = (row) => plainCell(row[ci] ?? "")));
    return out;
  }, [head]);
  const { body: rows, totals } = splitTotalRows(body, (row) => row[0] ?? "");
  const sort = useTableSort(rows, columns);
  const right = useMemo(() => head.map((_, ci) => ci > 0 && numberColumn(body.map((row) => row[ci] ?? ""))), [head, body]);
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      {/* break-word, not the answer's "anywhere": a long cell widens its column and the table
          scrolls in this box, instead of every column being squeezed to a letter wide. */}
      <table className="w-full border-collapse text-xs [overflow-wrap:break-word]">
        <thead>
          <tr className="border-b border-line">
            {head.map((cell, ci) => {
              const links = o.inLink ? [] : headerLinks(cell);
              return (
                <SortableTh
                  key={ci}
                  sort={sort}
                  col={String(ci)}
                  align={right[ci] ? "right" : undefined}
                  className={`px-3 py-2 text-[11px] font-medium text-ink2 ${right[ci] ? "text-right" : "text-left"}`}
                  after={
                    links.length
                      ? links.map(([text, href], li) => (
                          <MdLink key={li} href={href} label={`Open ${text}`}>
                            <ExternalLink aria-hidden className="inline h-3 w-3" />
                          </MdLink>
                        ))
                      : undefined
                  }
                >
                  {plainCell(cell) ? inline(cell, { ...o, inLink: true }) : <span className="sr-only">Column {ci + 1}</span>}
                </SortableTh>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {[...sort.rows, ...totals].map((row, ri) => (
            <tr key={ri} className="border-b border-line last:border-b-0">
              {row.map((cell, ci) => (
                <td key={ci} className={`px-3 py-2 align-top text-ink ${right[ci] ? "text-right tabular-nums" : ""}`}>
                  {inline(cell, o)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function blocks(src: string, o: InlineOpts): ReactNode[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // fenced code
    if (line.match(/^\s*```(\w*)\s*$/)) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); ) {
        code.push(lines[i]);
        i++;
      }
      i++;
      out.push(
        <pre
          key={key++}
          className="overflow-x-auto rounded-lg border border-line bg-sunk p-3 text-xs leading-[18px] text-ink"
        >
          <code className="block whitespace-pre-wrap break-words font-mono">{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    if (HR_RE.test(line)) {
      out.push(<hr key={key++} className="border-line" />);
      i++;
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      const cls = HEADING_CLASSES[level];
      const Tag = `h${level + 1}` as "h2" | "h3" | "h4" | "h5";
      out.push(
        <Tag key={key++} className={`${cls} text-brand-fg dark:text-brand-bg`}>
          {inline(heading[2], o)}
        </Tag>,
      );
      i++;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(
        <blockquote
          key={key++}
          className="border-l-2 border-line2 py-0.5 pl-3 text-ink2"
        >
          {blocks(quoted.join("\n"), o)}
        </blockquote>,
      );
      continue;
    }

    // table — header row followed by a |---|---| divider
    if (line.includes("|") && i + 1 < lines.length && TABLE_DIVIDER_RE.test(lines[i + 1])) {
      const cells = (row: string) =>
        row
          .replace(/^\s*\|/, "")
          .replace(/\|\s*$/, "")
          .split("|")
          .map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        body.push(cells(lines[i]));
        i++;
      }
      out.push(<MdTable key={key++} head={head} body={body} o={o} />);
      continue;
    }

    if (OL_RE.test(line)) {
      const items: string[] = [];
      // It starts at the number written, so a list that a paragraph or a code block splits keeps counting.
      const start = Number(/^\s*(\d{1,9})/.exec(line)?.[1] ?? 1);
      while (i < lines.length && OL_RE.test(lines[i])) {
        items.push(lines[i].match(OL_RE)![1]);
        i++;
        // Empty lines between items are still one list.
        let next = i;
        while (next < lines.length && !lines[next].trim()) next++;
        if (next > i && next < lines.length && OL_RE.test(lines[next])) i = next;
      }
      out.push(
        <ol key={key++} start={start === 1 ? undefined : start} className="list-decimal space-y-1 pl-5 marker:text-ink3">
          {items.map((item, ii) => (
            <li key={ii} className="pl-1">
              {inline(item, o)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    if (UL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && UL_RE.test(lines[i])) {
        items.push(lines[i].match(UL_RE)![1]);
        i++;
      }
      // A checklist: a box instead of the bullet, ticked or not; a screen reader hears which.
      if (items.every((item) => TASK_RE.test(item))) {
        out.push(
          <ul key={key++} className="space-y-1">
            {items.map((item, ii) => {
              const [, mark, text] = item.match(TASK_RE)!;
              const done = mark !== " ";
              return (
                <li key={ii} className="flex items-start gap-2">
                  <span
                    aria-hidden
                    className={`mt-[0.3em] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border ${
                      done ? "border-primary bg-primary text-white" : "border-brand-text/40 dark:border-brand-bg/40"
                    }`}
                  >
                    {done && (
                      <svg viewBox="0 0 12 12" className="h-2.5 w-2.5">
                        <path d="M2.5 6.5l2.2 2.2L9.5 3.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="sr-only">{done ? "Done: " : "To do: "}</span>
                    {inline(text, o)}
                  </span>
                </li>
              );
            })}
          </ul>,
        );
        continue;
      }
      out.push(
        <ul key={key++} className="list-disc space-y-1 pl-5 marker:text-ink3">
          {items.map((item, ii) => (
            <li key={ii} className="pl-1">
              {inline(item, o)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // paragraph — everything up to the next block-level construct
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !HEADING_RE.test(lines[i]) &&
      !UL_RE.test(lines[i]) &&
      !OL_RE.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*```/.test(lines[i]) &&
      !HR_RE.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    out.push(<p key={key++}>{inline(para.join(" "), o)}</p>);
  }

  return out;
}

export const Markdown = memo(function Markdown({
  text,
  citations,
  compact,
  images = "any",
}: {
  text: string;
  /** url → source meta, so `[[n]]` citations get a real title on hover. */
  citations?: Map<string, CitationSource>;
  /** Tighter type + spacing, for panels like the SERP AI answer. */
  compact?: boolean;
  /** "local" for model-written text that read the user's data (AI chat): no outside images. */
  images?: ImagePolicy;
}) {
  const rendered = useMemo(() => blocks(stripLabelNoise(text || ""), { cites: citations, images }), [text, citations, images]);
  return (
    <div
      className={`min-w-0 [overflow-wrap:anywhere] ${
        compact
          ? "space-y-2 text-[13px] leading-5 text-ink"
          : "space-y-3 text-[14px] leading-[22px] text-ink"
      }`}
    >
      {rendered}
    </div>
  );
});
