// Table sorting: the comparator every sortable table shares (tableSort.ts), the hook and header
// cell built on it (SortableTh.tsx), and DataTable sorting before it pages.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { naturalDir, sortKey, sortRows, splitTotalRows } from "@/components/ui/tableSort";
import { SortButton, SortableTh, useServerSort, useTableSort, type SortColumns, type TableSort } from "@/components/ui/SortableTh";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { mount } from "@/components/dashboard/__tests__/hookRunner";

const id = <T>(v: T) => v;
const asc = (values: unknown[]) => sortRows(values, id, "asc");
const desc = (values: unknown[]) => sortRows(values, id, "desc");

describe("sortKey reads cells the way they are shown", () => {
  it("numbers, percentages, compact counts, currency and positions are numbers", () => {
    assert.equal(sortKey(42).n, 42);
    assert.equal(sortKey("3.45%").n, 3.45);
    assert.equal(sortKey("-2.5%").n, -2.5);
    assert.equal(sortKey("−4").n, -4);
    assert.equal(sortKey("+12%").n, 12);
    assert.equal(sortKey("1.2k").n, 1200);
    assert.equal(sortKey("1.2K").n, 1200);
    assert.equal(sortKey("3M").n, 3e6);
    assert.equal(sortKey("2.1B").n, 2.1e9);
    assert.equal(sortKey("1,234,567").n, 1234567);
    assert.equal(sortKey("$1,200.50").n, 1200.5);
    assert.equal(sortKey("€ 9").n, 9);
    assert.equal(sortKey(".5").n, 0.5);
    const pos = sortKey("#4.2");
    assert.equal(pos.n, 4.2);
    assert.equal(pos.position, true);
    assert.equal(sortKey(true).n, 1);
    assert.equal(sortKey(false).n, 0);
  });

  it("ISO and written-out dates are timestamps; a bare year stays a number", () => {
    assert.equal(sortKey("2026-10-28").n, Date.parse("2026-10-28"));
    assert.equal(sortKey("2026-10-28T09:30:00Z").n, Date.parse("2026-10-28T09:30:00Z"));
    assert.equal(sortKey("2026-10").n, Date.parse("2026-10"));
    // Postgres' text form of a timestamptz.
    assert.equal(sortKey("2026-10-28 09:30:00.123+00").n, Date.parse("2026-10-28T09:30:00.123Z"));
    // Written-out dates are wall-clock days, read like ISO days whatever the machine's time zone.
    assert.equal(sortKey("Oct 28, 2026").n, Date.UTC(2026, 9, 28));
    assert.equal(sortKey("28 October 2026").n, Date.UTC(2026, 9, 28));
    assert.equal(sortKey("Tue, Oct 28, 2026, 3:04 PM").n, Date.UTC(2026, 9, 28, 15, 4));
    assert.equal(sortKey("Oct 2026").n, Date.UTC(2026, 9, 1));
    assert.equal(sortKey(new Date("2026-01-02")).n, Date.parse("2026-01-02"));
    assert.equal(sortKey("2026").n, 2026);
    assert.equal(sortKey("Page 3").rank, 1, "a label with a number is not a date");
  });

  it("placeholders are empty, text is text", () => {
    for (const v of [null, undefined, "", "  ", "—", "–", "-", "n/a", "N/A", NaN, new Date("nope"), { a: 1 }])
      assert.equal(sortKey(v).rank, 2, `${String(v)} is empty`);
    // "NA" is Namibia in a country column; only "n/a" with its slash is a placeholder.
    for (const v of ["NA", "na"]) assert.equal(sortKey(v).rank, 1, `${v} is text`);
    assert.equal(sortKey("hello").rank, 1);
    assert.equal(sortKey("$").rank, 1);
    assert.equal(sortKey("1.2.3").rank, 1);
  });
});

describe("SEO-style text is never mistaken for a date", () => {
  it("keywords that start like a month stay text and sort A→Z", () => {
    const kw = ["seo tools", "zebra", "marketing 2024", "apple", "decor 2025", "yoga", "mayor 12", "backlinks", "sunny may 5", "june bug 3"];
    for (const k of kw) assert.equal(sortKey(k).rank, 1, `${k} is text`);
    assert.deepEqual(asc(kw), ["apple", "backlinks", "decor 2025", "june bug 3", "marketing 2024", "mayor 12", "seo tools", "sunny may 5", "yoga", "zebra"]);
  });

  it("real month names and abbreviations still read as dates", () => {
    for (const d of ["May 12", "Sept 3, 2026", "September 3, 2026", "3 Sep 2026", "Mon, Mar 2, 2026", "dec. 25, 2025"])
      assert.equal(sortKey(d).rank, 0, `${d} is a date`);
  });
});

describe("a column is read as a whole", () => {
  it("numeric dates are parsed once one cell settles day-first or month-first", () => {
    assert.deepEqual(asc(["12/01/2025", "01/02/2026", "03/15/2025"]), ["03/15/2025", "12/01/2025", "01/02/2026"]);
    assert.deepEqual(asc(["01/12/2025", "02/01/2026", "15/03/2025"]), ["15/03/2025", "01/12/2025", "02/01/2026"]);
    assert.deepEqual(asc(["15.03.2025", "01.12.2025", "02.01.2026"]), ["15.03.2025", "01.12.2025", "02.01.2026"]);
    assert.deepEqual(desc(["15.03.2025", "01.12.2025", "—", "02.01.2026"]), ["02.01.2026", "01.12.2025", "15.03.2025", "—"]);
  });

  it("numeric dates that never settle the order, or contradict each other, stay text", () => {
    assert.equal(sortKey("03/04/2026").rank, 1);
    const unsettled = ["03/04/2026", "01/02/2025"];
    assert.deepEqual(asc(unsettled), ["01/02/2025", "03/04/2026"], "text order");
    assert.deepEqual(asc(["13/01/2026", "01/13/2026"]), ["01/13/2026", "13/01/2026"], "contradictory: text order");
  });

  it("times compare in one unit; m is minutes beside times and millions elsewhere", () => {
    assert.deepEqual(asc(["120ms", "1.2s", "45ms", ""]), ["45ms", "120ms", "1.2s", ""]);
    assert.deepEqual(asc(["2h", "45s", "30m", "5m", "1 min"]), ["45s", "1 min", "5m", "30m", "2h"]);
    assert.deepEqual(asc(["10m", "5m", "30", "2.5k"]), ["30", "2.5k", "5m", "10m"], "no times: m is millions");
  });

  it("file sizes compare in bytes", () => {
    assert.deepEqual(asc(["2.5 MB", "10 MB", "900 KB", "1.1 GB"]), ["900 KB", "2.5 MB", "10 MB", "1.1 GB"]);
  });

  it("an ISO day and the same day written out compare equal, so ties keep their order", () => {
    assert.deepEqual(asc(["Oct 28, 2026", "2026-10-28", "2026-10-27"]), ["2026-10-27", "Oct 28, 2026", "2026-10-28"]);
    assert.deepEqual(desc(["2026-10-28", "Oct 28, 2026", "Oct 29, 2026"]), ["Oct 29, 2026", "2026-10-28", "Oct 28, 2026"]);
  });
});

describe("sortRows", () => {
  it("orders percentages numerically, not as strings", () => {
    assert.deepEqual(asc(["10%", "9.5%", "100%", "0.4%"]), ["0.4%", "9.5%", "10%", "100%"]);
    assert.deepEqual(desc(["10%", "9.5%", "100%", "0.4%"]), ["100%", "10%", "9.5%", "0.4%"]);
  });

  it("orders compact counts by their real size", () => {
    assert.deepEqual(desc(["1.2k", "950", "3M", "2.5k", "12"]), ["3M", "2.5k", "1.2k", "950", "12"]);
  });

  it("orders numbers stored as numbers and as text the same way", () => {
    assert.deepEqual(asc([10, "9", 100, "1,000"]), ["9", 10, 100, "1,000"]);
  });

  it("orders dates by time, across formats and years", () => {
    assert.deepEqual(asc(["2026-10-28", "2025-12-31", "2026-01-05"]), ["2025-12-31", "2026-01-05", "2026-10-28"]);
    assert.deepEqual(desc(["Jan 5, 2026", "Dec 31, 2025", "Oct 28, 2026"]), [
      "Oct 28, 2026",
      "Jan 5, 2026",
      "Dec 31, 2025",
    ]);
  });

  it("orders text case-insensitively with digit runs as numbers", () => {
    assert.deepEqual(asc(["page 10", "Page 2", "banana", "Apple"]), ["Apple", "banana", "Page 2", "page 10"]);
    assert.deepEqual(desc(["page 10", "Page 2", "banana", "Apple"]), ["page 10", "Page 2", "banana", "Apple"]);
  });

  it("keeps empty cells last in both directions, in their incoming order", () => {
    const rows = [
      { id: "a", v: "—" },
      { id: "b", v: 3 },
      { id: "c", v: null },
      { id: "d", v: 1 },
      { id: "e", v: "" },
      { id: "f", v: 2 },
    ];
    const ids = (r: typeof rows) => r.map((x) => x.id).join("");
    assert.equal(ids(sortRows(rows, (r) => r.v, "asc")), "dfbace");
    assert.equal(ids(sortRows(rows, (r) => r.v, "desc")), "bfdace");
  });

  it("is stable: ties keep their incoming order whichever way it sorts", () => {
    const rows = [
      { id: 1, g: "b" },
      { id: 2, g: "a" },
      { id: 3, g: "B" },
      { id: 4, g: "a" },
      { id: 5, g: "b" },
    ];
    assert.deepEqual(sortRows(rows, (r) => r.g, "asc").map((r) => r.id), [2, 4, 1, 3, 5]);
    assert.deepEqual(sortRows(rows, (r) => r.g, "desc").map((r) => r.id), [1, 3, 5, 2, 4]);
  });

  it("never mutates its input, and treats an accessor that throws as an empty cell", () => {
    const input = [3, 1, 2];
    const out = sortRows(input, id, "asc");
    assert.deepEqual(input, [3, 1, 2]);
    assert.deepEqual(out, [1, 2, 3]);
    const thrown = sortRows([{ v: 1 }, { v: 0 }], (r) => (r.v ? r.v : (null as unknown as { x: number }).x), "asc");
    assert.deepEqual(thrown.map((r) => r.v), [1, 0]);
  });
});

describe("naturalDir picks the first click's direction from the column's values", () => {
  it("biggest-first for numbers and dates, A→Z for text, best-first for positions", () => {
    assert.equal(naturalDir([5, 9], id), "desc");
    assert.equal(naturalDir(["3.2%"], id), "desc");
    assert.equal(naturalDir(["2026-10-28"], id), "desc");
    assert.equal(naturalDir(["beta", "alpha"], id), "asc");
    assert.equal(naturalDir(["#3", "#1"], id), "asc");
  });

  it("skips empty cells and falls back to ascending", () => {
    assert.equal(naturalDir(["—", null, 4], id), "desc");
    assert.equal(naturalDir(["—", null], id), "asc");
    assert.equal(naturalDir([], id), "asc");
  });
});

interface Row {
  name: string;
  clicks: number | null;
  pos: string;
}
const ROWS: Row[] = [
  { name: "beta", clicks: 10, pos: "#3" },
  { name: "Alpha", clicks: null, pos: "#1" },
  { name: "gamma", clicks: 250, pos: "—" },
  { name: "delta", clicks: 40, pos: "#12" },
];
const COLS: SortColumns<Row> = {
  name: (r) => r.name,
  clicks: (r) => r.clicks,
  pos: (r) => r.pos,
  oldest: { value: (r) => r.clicks, first: "asc" },
};

describe("useTableSort", () => {
  it("keeps the incoming order until a header is clicked, then sorts and flips", async () => {
    let sorts = 0;
    const m = mount((p: { rows: Row[] }) => useTableSort(p.rows, COLS, { onSort: () => sorts++ }), { rows: ROWS });
    assert.equal(m.result.rows, ROWS, "unsorted: the very same array, in server order");
    assert.equal(m.result.key, null);

    m.result.toggle("clicks");
    await m.settle();
    assert.equal(m.result.key, "clicks");
    assert.equal(m.result.dir, "desc", "numbers sort biggest-first on the first click");
    assert.deepEqual(m.result.rows.map((r) => r.name), ["gamma", "delta", "beta", "Alpha"]);

    m.result.toggle("clicks");
    await m.settle();
    assert.equal(m.result.dir, "asc");
    assert.deepEqual(m.result.rows.map((r) => r.name), ["beta", "delta", "gamma", "Alpha"], "empty stays last");

    m.result.toggle("name");
    await m.settle();
    assert.equal(m.result.dir, "asc", "text sorts A→Z on the first click");
    assert.deepEqual(m.result.rows.map((r) => r.name), ["Alpha", "beta", "delta", "gamma"]);

    m.result.toggle("pos");
    await m.settle();
    assert.equal(m.result.dir, "asc", "positions sort #1-first");
    assert.deepEqual(m.result.rows.map((r) => r.pos), ["#1", "#3", "#12", "—"]);

    m.result.toggle("oldest");
    await m.settle();
    assert.equal(m.result.dir, "asc", "an explicit first direction wins");
    assert.equal(sorts, 5, "onSort runs on every change, so a pager can go back to page 1");

    m.result.toggle("nope");
    await m.settle();
    assert.equal(m.result.key, "oldest", "an unknown column is ignored");
    assert.equal(sorts, 5);
    assert.equal(m.result.can("nope"), false);
    assert.equal(m.result.can("name"), true);
  });

  it("keeps the chosen order when the rows change (a filter, a reload)", async () => {
    const m = mount((p: { rows: Row[] }) => useTableSort(p.rows, COLS), { rows: ROWS });
    m.result.toggle("clicks");
    await m.settle();
    m.rerender({ rows: ROWS.filter((r) => r.name !== "gamma") });
    assert.deepEqual(m.result.rows.map((r) => r.name), ["delta", "beta", "Alpha"]);
  });
});

const sortStub = (key: string | null, dir: "asc" | "desc"): Pick<TableSort<Row>, "key" | "dir" | "toggle" | "can"> => ({
  key,
  dir,
  toggle: () => {},
  can: (k) => k in COLS,
});
const th = (props: Record<string, unknown>) =>
  renderToStaticMarkup(createElement("table", null, createElement("thead", null, createElement("tr", null, createElement(SortableTh, props as never)))));

describe("SortableTh", () => {
  it("marks the sorted column with aria-sort and gives every sortable header a keyboard button", () => {
    const sorted = th({ sort: sortStub("clicks", "asc"), col: "clicks", align: "right", className: "px-2", children: "Clicks" });
    assert.match(sorted, /<th scope="col" aria-sort="ascending"/);
    assert.match(sorted, /<button type="button" class="[^"]*focus-visible:outline-2[^"]*flex-row-reverse/);
    assert.match(sorted, /cursor-pointer select-none hover:text-ink/);

    const down = th({ sort: sortStub("clicks", "desc"), col: "clicks", children: "Clicks" });
    assert.match(down, /aria-sort="descending"/);

    const other = th({ sort: sortStub("clicks", "asc"), col: "name", children: "Name" });
    assert.doesNotMatch(other, /aria-sort/);
    assert.match(other, /<button/);
    assert.match(other, /opacity-40/, "an unsorted column shows the faint both-ways chevrons");
  });

  it("renders a plain header for a column with no order", () => {
    const plain = th({ sort: sortStub(null, "asc"), children: "Trend", className: "px-2" });
    assert.equal(plain, '<table><thead><tr><th scope="col" class="px-2">Trend</th></tr></thead></table>');
    const unknown = th({ sort: sortStub(null, "asc"), col: "spark", children: "Trend" });
    assert.doesNotMatch(unknown, /<button/);
  });
});

/** The first element in a tree whose type is `type`. */
function find(node: ReactNode, type: unknown, where: (props: Record<string, unknown>) => boolean = () => true): ReactElement | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = find(n, type, where);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const props = node.props as Record<string, unknown>;
  if (node.type === type && where(props)) return node;
  return find(props.children as ReactNode, type, where);
}

describe("DataTable", () => {
  interface Kw {
    keyword: string;
    clicks: number;
    ctr: number;
  }
  const kws: Kw[] = [
    { keyword: "b", clicks: 5, ctr: 0.031 },
    { keyword: "a", clicks: 50, ctr: 0.2 },
    { keyword: "d", clicks: 1, ctr: 0.5 },
    { keyword: "c", clicks: 20, ctr: 0.0045 },
    { keyword: "e", clicks: 9, ctr: 0.01 },
  ];
  const columns: Column<Kw>[] = [
    { key: "keyword", label: "Keyword" },
    { key: "clicks", label: "Clicks", align: "right" },
    // Keyed on a field rows do not have: sorts by what the cell shows.
    { key: "shown", label: "CTR", render: (r) => `${(r.ctr * 100).toFixed(2)}%` },
    { key: "trend", label: "Trend", noSort: true, render: () => createElement("svg") },
  ];
  const bodyText = (el: unknown) =>
    [...renderToStaticMarkup(el as ReactElement).matchAll(/<tr class="group[^>]*>\s*<td[^>]*>([^<]*)</g)].map((m) => m[1]);

  it("sorts the whole list before paging, so page 1 is the true top", async () => {
    const m = mount(
      (p: { rows: Kw[] }) => DataTable({ columns, rows: p.rows, pageSize: 2, actions: false }),
      { rows: kws },
    );
    assert.deepEqual(bodyText(m.result), ["b", "a"], "server order until clicked");
    const clicks = find(m.result, SortableTh, (p) => p.col === "clicks");
    assert.ok(clicks);
    (clicks.props as { sort: TableSort<Kw> }).sort.toggle("clicks");
    await m.settle();
    assert.deepEqual(bodyText(m.result), ["a", "c"], "biggest clicks first, across all pages");
    (find(m.result, SortableTh, (p) => p.col === "shown")!.props as { sort: TableSort<Kw> }).sort.toggle("shown");
    await m.settle();
    assert.deepEqual(bodyText(m.result), ["d", "a"], "rendered percentages sort as numbers");
  });

  it("gives noSort columns no sort affordance", () => {
    const m = mount(() => DataTable({ columns, rows: kws, actions: false }), {});
    const trend = find(m.result, SortableTh, (p) => p.children !== undefined && (p as { col?: string }).col === undefined);
    assert.ok(trend, "the Trend header renders without a sortable col");
    const html = renderToStaticMarkup(m.result as ReactElement);
    assert.equal((html.match(/<button type="button"/g) ?? []).length, 3, "three sortable headers, no button on Trend");
  });
});

describe("Markdown tables in answers", () => {
  const md = async (text: string) => {
    const { Markdown } = await import("@/components/ui/Markdown");
    return renderToStaticMarkup(createElement(Markdown, { text }));
  };
  const head = (html: string) => html.slice(0, html.indexOf("</thead>"));
  const firstCells = (html: string) => [...html.matchAll(/<tr class="border-b[^"]*"><td[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));

  it("get sortable headers; a header's link stays a link, beside the button and never in it", async () => {
    const html = await md("| Keyword | [Volume](https://example.com/v) |\n|---|---|\n| **seo** | 1.2k |\n| geo | 950 |");
    assert.equal((html.match(/<th scope="col"[^>]*cursor-pointer[^>]*><button type="button"/g) ?? []).length, 2);
    for (const button of head(html).match(/<button[\s\S]*?<\/button>/g) ?? []) assert.doesNotMatch(button, /<a\b/, "no link in a sort button");
    assert.match(head(html), /<\/button><span[^>]*><a href="https:\/\/example.com\/v" target="_blank"[^>]*aria-label="Open Volume"/, "the link sits beside the button");
    assert.match(head(html), /<button[^>]*>Volume</, "the button reads the link's text");
    assert.match(html, /<strong[^>]*>seo<\/strong>/, "cells still render their markdown");
  });

  it("a blank header is announced as Column N", async () => {
    const html = await md("|  | B |\n|---|---|\n| 1 | 2 |");
    assert.match(head(html), /<button type="button"[^>]*><span class="sr-only">Column 1<\/span>/);
  });

  it("a closing Total row is not one of the rows it sums: it stays at the bottom", async () => {
    const html = await md("| Page | Clicks |\n|---|---|\n| /a | 5 |\n| /b | 50 |\n| **Total** | 55 |");
    assert.deepEqual(firstCells(html), ["/a", "/b", "Total"]);
  });
});

describe("splitTotalRows", () => {
  const label = (r: string[]) => r[0];
  it("pins trailing Total / Sum / Overall rows only", () => {
    const rows = [["a"], ["Total"], ["b"], ["**Grand total**"], ["Sum"]];
    const { body, totals } = splitTotalRows(rows, label);
    assert.deepEqual(body.map(label), ["a", "Total", "b"], "a Total mid-table is an ordinary row");
    assert.deepEqual(totals.map(label), ["**Grand total**", "Sum"]);
    assert.deepEqual(splitTotalRows([["Overall"]], label).totals, [], "a table of only totals keeps its row");
    assert.deepEqual(splitTotalRows([["Totally real"], ["x"]], label).totals, []);
  });
});

describe("DataTable sortValue may be null", () => {
  it("sorts null last in both directions", async () => {
    type K = { k: string; kd: number | null };
    const rows: K[] = [{ k: "a", kd: 40 }, { k: "b", kd: null }, { k: "c", kd: 12 }, { k: "d", kd: null }];
    const columns: Column<K>[] = [
      { key: "k", label: "Keyword" },
      { key: "kd", label: "KD", sortValue: (r) => r.kd ?? null, value: (r) => r.kd ?? 0 },
    ];
    const m = mount(() => DataTable({ columns, rows, actions: false }), {});
    const sortOf = () => (find(m.result, SortableTh, (p) => p.col === "kd")!.props as { sort: TableSort<K> }).sort;
    const order = () => [...renderToStaticMarkup(m.result as ReactElement).matchAll(/<tr class="group[^>]*>\s*<td[^>]*>([^<]*)</g)].map((x) => x[1]).join("");
    sortOf().toggle("kd");
    await m.settle();
    assert.equal(order(), "acbd", "biggest first, empties last");
    sortOf().toggle("kd");
    await m.settle();
    assert.equal(order(), "cabd", "ascending: still last");
  });
});

describe("useServerSort", () => {
  it("keeps only the order (each column's first direction given) and calls onSort", async () => {
    let resets = 0;
    const m = mount(() => useServerSort({ words: "desc", source: "asc" }, { onSort: () => resets++ }), {});
    assert.equal(m.result.key, null);
    m.result.toggle("words");
    await m.settle();
    assert.deepEqual([m.result.key, m.result.dir], ["words", "desc"]);
    m.result.toggle("words");
    await m.settle();
    assert.deepEqual([m.result.key, m.result.dir], ["words", "asc"]);
    m.result.toggle("source");
    await m.settle();
    assert.deepEqual([m.result.key, m.result.dir], ["source", "asc"]);
    m.result.toggle("nope");
    await m.settle();
    assert.equal(m.result.key, "source");
    assert.equal(resets, 3);
  });
});

describe("SortButton (a list laid out as a grid)", () => {
  it("says its state in its own label, since there is no <th> for aria-sort", () => {
    const html = renderToStaticMarkup(createElement(SortButton, { sort: sortStub("made", "desc"), col: "made", children: "Made" } as never));
    assert.match(html, /^<button type="button"[^>]*>Made<span class="sr-only">, sorted descending<\/span><svg/);
    const idle = renderToStaticMarkup(createElement(SortButton, { sort: sortStub("made", "desc"), col: "size", children: "Size" } as never));
    assert.doesNotMatch(idle, /sorted/);
  });
});

describe("Google AI Mode answer tables", () => {
  it("sort by their headers, name a blank header, and keep a Total row last", async () => {
    const { AiModeView } = await import("@/components/serp/AiModeView");
    const answer = {
      keyword: "best crm", locationCode: 2840, languageCode: "en", checkUrl: "", datetime: "", spell: null, markdown: "",
      references: [], followUps: [], empty: false, unknownTypes: [],
      parts: [{ kind: "table", markdown: "", references: [], header: ["Tool", "Price", ""], rows: [["HubSpot", "$20", "a"], ["Pipedrive", "$14.90", "b"], ["Total", "$34.90", ""]] }],
    };
    const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
    const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
    const view = createElement(AiModeView, { answer, keyword: "best crm", device: "desktop", onFollowUp: () => {} } as never);
    const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, view));
    const thead = html.slice(html.indexOf("<thead"), html.indexOf("</thead>"));
    assert.equal((thead.match(/<th scope="col"[^>]*cursor-pointer[^>]*><button type="button"/g) ?? []).length, 3);
    assert.match(thead, /<span class="sr-only">Column 3<\/span>/);
    const firsts = [...html.matchAll(/<tr class="border-t[^"]*"><td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
    assert.deepEqual(firsts, ["HubSpot", "Pipedrive", "Total"]);
  });
});
