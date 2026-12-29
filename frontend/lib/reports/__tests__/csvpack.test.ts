// The audit's CSV pack (lib/reports/audit/csvpack): which files the zip holds, what each row is,
// and that every cell a client opens in a spreadsheet stays text.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { auditDatasets } from "@/lib/audit/export";
import { parseCsv } from "@/lib/csv";
import { buildCsvPack, csvPackFileName } from "../audit/csvpack";
import { sampleReport } from "./fixtures";

/** Each file in the zip: its bytes, its text (TextDecoder drops the BOM) and its records. */
function open(zip: Uint8Array): Map<string, { bytes: Uint8Array; raw: string; headers: string[]; rows: string[][] }> {
  const out = new Map<string, { bytes: Uint8Array; raw: string; headers: string[]; rows: string[][] }>();
  for (const [name, bytes] of Object.entries(unzipSync(zip))) {
    const raw = strFromU8(bytes);
    const { headers, rows } = parseCsv(raw);
    out.set(name, { bytes, raw, headers, rows });
  }
  return out;
}

describe("buildCsvPack", () => {
  const report = sampleReport();

  it("issues, the issue × URL to-do list, pages, and every other section of the audit export", () => {
    const pack = buildCsvPack(report, { domain: "acme-outdoor.example" });
    assert.equal(pack.fileName, "acme-outdoor.example-audit-2026-10-01.zip");
    const files = open(pack.zip);
    const names = [...files.keys()];
    assert.deepEqual(names.slice(0, 3), ["issues.csv", "issue-urls.csv", "pages.csv"]);
    const others = auditDatasets(report).filter((s) => s.name !== "Issues" && s.name !== "Pages");
    assert.equal(names.length, 3 + others.length);
    assert.ok(names.includes("summary.csv"));
    assert.deepEqual(pack.files.map((f) => f.name), names, "the list the Library shows is the zip's");
    for (const [name, f] of files) {
      assert.deepEqual([...f.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${name} starts with a UTF-8 BOM`);
      assert.ok(!/[^\r]\n/.test(f.raw.replace(/"[^"]*"/g, "")), `${name} ends records with CRLF`);
    }
  });

  it("issues.csv: one row per rule, errors first, with why, how and sample URLs", () => {
    const issues = open(buildCsvPack(report).zip).get("issues.csv")!;
    assert.deepEqual(issues.headers.slice(0, 7), ["Severity", "Group", "Category", "Issue", "Issue ID", "Pages affected", "Coverage %"]);
    assert.ok(!issues.headers.includes("AI priority"), "no AI columns without an AI-written report");
    assert.equal(issues.rows.length, report.hints.length);
    const sev = issues.rows.map((r) => r[0]);
    assert.equal(sev.indexOf("warning") > sev.lastIndexOf("error"), true);
    const dup = issues.rows.find((r) => r[4] === "title-duplicate")!;
    assert.equal(dup[1], "SEO");
    assert.equal(dup[2], "On-page");
    assert.equal(dup[5], "4");
    assert.equal(dup[12].split("\n").length, 4, "every sample URL, one per line in the cell");
    assert.ok(dup[10].length > 10 && dup[11].length > 10);
  });

  it("issue-urls.csv: every failing page from the complete record; a site-wide rule is one task", () => {
    const pack = buildCsvPack(report, { domain: "acme-outdoor.example" });
    const urls = open(pack.zip).get("issue-urls.csv")!;
    const fromPages = report.pages.reduce((n, p) => n + (p.issueIds?.length ?? 0), 0);
    const siteWide = report.hints.filter((h) => !report.pages.some((p) => p.issueIds?.includes(h.id)) && (h.siteLevel || !h.count)).length;
    assert.equal(urls.rows.length, fromPages + siteWide);
    const blocked = urls.rows.filter((r) => r[2] === "geo-block-perplexity");
    assert.deepEqual(blocked.map((r) => [r[4], r[8]]), [["https://acme-outdoor.example/", "yes"]]);
    const desc = urls.rows.filter((r) => r[2] === "desc-duplicate");
    assert.equal(desc.length, report.pages.filter((p) => p.issueIds?.includes("desc-duplicate")).length);
    assert.deepEqual(desc.map((r) => r[4]), [...desc.map((r) => r[4])].sort(), "sorted by URL");
    assert.equal(urls.headers.at(-1), "Done", "an empty column to tick off");
  });

  it("pages.csv names the failed rules, not their ids", () => {
    const pages = open(buildCsvPack(report).zip).get("pages.csv")!;
    assert.equal(pages.rows.length, report.pages.length);
    const home = pages.rows.find((r) => r[0] === "https://acme-outdoor.example/")!;
    const col = pages.headers.indexOf("Failed rules");
    const labels = new Map(report.hints.map((h) => [h.id, h.label]));
    const want = report.pages.find((p) => p.url === "https://acme-outdoor.example/")!.issueIds!.map((id) => labels.get(id) ?? id).join("; ");
    assert.equal(home[col], want);
  });

  it("the AI's priorities ride along when a client report ranked the issues", () => {
    const pack = buildCsvPack(report, {
      aiFindings: [
        { hintId: "desc-duplicate", impact: "high", effort: "medium" },
        { hintId: "geo-block-perplexity", impact: "high", effort: "small" },
      ],
    });
    const issues = open(pack.zip).get("issues.csv")!;
    const at = (h: string) => issues.headers.indexOf(h);
    assert.ok(at("AI priority") > 0);
    const desc = issues.rows.find((r) => r[4] === "desc-duplicate")!;
    assert.deepEqual([desc[at("AI priority")], desc[at("AI impact")], desc[at("AI effort")]], ["1", "high", "medium"]);
    const other = issues.rows.find((r) => r[4] === "title-short")!;
    assert.deepEqual([other[at("AI priority")], other[at("AI impact")]], ["", ""]);
  });

  it("crawled text that a spreadsheet would run as a formula is neutralised in every file", () => {
    const r = sampleReport();
    const hostile = ['=HYPERLINK("https://evil.example","Click")', "+cmd|' /C calc'!A0", "-2+3", "@SUM(A1:A9)", "\t=1+1"];
    r.pages = r.pages.map((p, i) => (i < hostile.length ? { ...p, title: hostile[i], metaDescription: hostile[i] } : p));
    r.hints = r.hints.map((h, i) => (i === 1 ? { ...h, label: '=IMPORTXML("https://evil.example")', how: "@risk" } : h));
    const files = open(buildCsvPack(r).zip);
    let checked = 0;
    for (const [name, f] of files) {
      for (const row of [f.headers, ...f.rows]) {
        for (const cell of row) {
          // A plain number (a delta, a count) is data; anything else starting like a formula must not.
          if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(cell)) continue;
          assert.ok(!/^[=+\-@\t\r]/.test(cell), `${name}: ${JSON.stringify(cell).slice(0, 60)}`);
          checked++;
        }
      }
    }
    assert.ok(checked > 1000);
    const pages = files.get("pages.csv")!;
    assert.equal(pages.rows[0][pages.headers.indexOf("Title")], `'=HYPERLINK("https://evil.example","Click")`);
    const issues = files.get("issues.csv")!;
    assert.ok(issues.rows.some((row) => row[3] === `'=IMPORTXML("https://evil.example")`));
    assert.ok(issues.rows.some((row) => row[11] === "'@risk"));
  });

  it("the zip is the same bytes for the same run (the Library dedupes a second press)", () => {
    const a = buildCsvPack(report);
    const b = buildCsvPack(report);
    assert.deepEqual(Buffer.from(a.zip), Buffer.from(b.zip));
  });

  it("file names are safe", () => {
    assert.equal(csvPackFileName("Acme Outdoor/../x?.example", "2026-10-01T00:00:00Z"), "acme-outdoor-..-x-.example-audit-2026-10-01.zip");
    assert.equal(csvPackFileName("...", "nope"), `site-audit-${new Date().toISOString().slice(0, 10)}.zip`);
  });
});
