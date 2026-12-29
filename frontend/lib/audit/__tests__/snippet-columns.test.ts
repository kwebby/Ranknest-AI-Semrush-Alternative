// lib/audit/snippet-columns: the Custom JavaScript columns, shared by the Custom JS tab and the
// full-report export. The two used to keep a copy each and labelled the same data differently, so
// the export case below runs the real export and checks its headers against the helper.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { snippetColumns, snippetWidths } from "../snippet-columns";
import { auditDatasets } from "../export";
import { demoAuditReport } from "../demo";
import type { AuditReport } from "../types";

const here = path.dirname(fileURLToPath(import.meta.url));

type Result = { ok: boolean; values?: (string | number)[]; error?: string };
const page = (snippets: Record<string, Result>) => ({ snippets });
const run = (id: string, name: string, columns?: string[]) => ({ id, name, columns });
const labels = (cols: { label: string }[]) => cols.map((c) => c.label);

describe("snippetWidths", () => {
  it("takes the widest result per snippet, and one column for a failure", () => {
    const widths = snippetWidths([
      page({ a: { ok: true, values: [1, 2] }, b: { ok: false, error: "boom" } }),
      page({ a: { ok: true, values: [1, 2, 3] }, c: { ok: true, values: [] } }),
      { snippets: undefined },
    ]);
    assert.equal(widths.get("a"), 3);
    assert.equal(widths.get("b"), 1);
    // An empty result still keeps the snippet's one column.
    assert.equal(widths.get("c"), 1);
    assert.equal(widths.has("d"), false);
  });
});

describe("snippetColumns", () => {
  it("names a one-value snippet after the snippet, whatever single title it declared", () => {
    const cols = snippetColumns(
      [run("t", "Title tag", ["Old title"])],
      [page({ t: { ok: true, values: ["Home"] } })],
    );
    assert.deepEqual(cols, [{ id: "t", index: 0, label: "Title tag" }]);
  });

  it("uses a multi-value snippet's declared titles, then numbers past them", () => {
    const cols = snippetColumns(
      [run("h", "Hreflang", ["Links", "Has x-default"])],
      [page({ h: { ok: true, values: [3, "yes", "extra"] } })],
    );
    assert.deepEqual(labels(cols), ["Links", "Has x-default", "Hreflang 3"]);
    assert.deepEqual(cols.map((c) => c.index), [0, 1, 2]);
  });

  it("numbers every column when a snippet declared a single title and returned several values", () => {
    // The AI writer stores `[name]` for a one-value snippet, and a rename leaves it stale. The
    // export used to print that stale title first; the tab never did.
    const cols = snippetColumns(
      [run("s", "Schema Types", ["Schema types (old)"])],
      [page({ s: { ok: true, values: ["Article", "BreadcrumbList"] } })],
    );
    assert.deepEqual(labels(cols), ["Schema Types 1", "Schema Types 2"]);
  });

  it("keeps declared columns when every page failed, so the table keeps its shape", () => {
    const cols = snippetColumns(
      [run("h", "Hreflang", ["Links", "Has x-default"])],
      [page({ h: { ok: false, error: "timeout" } })],
    );
    assert.deepEqual(labels(cols), ["Links", "Has x-default"]);
  });

  it("gives a snippet that never reported one column, and keeps run order", () => {
    const cols = snippetColumns([run("a", "First"), run("b", "Second", ["X", "Y"])], []);
    assert.deepEqual(labels(cols), ["First", "X", "Y"]);
    assert.deepEqual(cols.map((c) => c.id), ["a", "b", "b"]);
  });
});

describe("the full-report export and the Custom JS tab agree", () => {
  const report = (): AuditReport => {
    const r = demoAuditReport("example.com");
    r.snippetRuns = [
      { id: "s", name: "Schema Types", ok: 2, failed: 0, sampleError: null, columns: ["Schema types (old)"] },
      { id: "h", name: "Hreflang", ok: 1, failed: 1, sampleError: "timeout", columns: ["Links", "Has x-default"] },
    ];
    r.pages[0].snippets = {
      s: { ok: true, values: ["Article", "BreadcrumbList"] },
      h: { ok: true, values: [3, "yes"] },
    };
    r.pages[1].snippets = { s: { ok: true, values: ["WebPage"] }, h: { ok: false, error: "timeout" } };
    return r;
  };

  it("exports the helper's headers and values", () => {
    const r = report();
    const set = auditDatasets(r).find((s) => s.name === "Custom JavaScript");
    assert.ok(set, "the Custom JavaScript section is exported");
    const expected = labels(snippetColumns(r.snippetRuns, r.pages));
    assert.deepEqual(expected, ["Schema Types 1", "Schema Types 2", "Links", "Has x-default"]);
    assert.deepEqual(set.headers, ["URL", ...expected]);
    assert.deepEqual(set.rows, [
      [r.pages[0].url, "Article", "BreadcrumbList", "3", "yes"],
      [r.pages[1].url, "WebPage", "", "error: timeout", ""],
    ]);
  });

  it("the tab builds its columns from the same helper", () => {
    // The tab is a client component, so this reads its source rather than rendering it.
    const src = readFileSync(path.join(here, "../../../components/audit/CustomJsTab.tsx"), "utf8");
    assert.match(src, /from "@\/lib\/audit\/snippet-columns"/);
    assert.match(src, /snippetColumns\(report\.snippetRuns/);
    assert.doesNotMatch(src, /run\.columns/, "no second copy of the labelling rule");
  });
});
