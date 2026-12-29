// lib/csv.ts: the one CSV writer (browser download and Library files) and its forgiving reader.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { CSV_BOM, csvCell, csvText, parseCsv, toCsv } from "../../csv";

describe("toCsv", () => {
  it("starts with a UTF-8 BOM and separates records with CRLF, none after the last", () => {
    const out = toCsv(["a", "b"], [["1", "2"], ["3", "4"]]);
    assert.equal(out, `${CSV_BOM}a,b\r\n1,2\r\n3,4`);
    assert.deepEqual([...Buffer.from(out, "utf8").subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  });

  it("can leave the BOM out", () => {
    assert.equal(toCsv(["a"], [["x"]], { bom: false }), "a\r\nx");
  });

  it("writes only the header when there are no rows", () => {
    assert.equal(toCsv(["only"], []), `${CSV_BOM}only`);
  });

  it("quotes cells with quotes, commas, CR or LF and doubles the quotes (RFC 4180)", () => {
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell("a,b"), '"a,b"');
    assert.equal(csvCell("line1\nline2"), '"line1\nline2"');
    assert.equal(csvCell("line1\r\nline2"), '"line1\r\nline2"');
    assert.equal(csvCell("cr\ronly"), '"cr\ronly"');
    assert.equal(csvCell("plain text"), "plain text");
    assert.equal(csvCell(""), "");
  });

  it("neutralises cells a spreadsheet would run as a formula", () => {
    for (const [input, expected] of [
      ["=1+1", "'=1+1"],
      ["+cmd|' /C calc'!A0", "'+cmd|' /C calc'!A0"],
      ["-2+3+cmd|' /C calc'!A0", "'-2+3+cmd|' /C calc'!A0"],
      ["@SUM(A1:A2)", "'@SUM(A1:A2)"],
      ["\t=evil()", "'\t=evil()"],
      ['=HYPERLINK("http://x.example","click")', `"'=HYPERLINK(""http://x.example"",""click"")"`],
    ] as const) {
      assert.equal(csvCell(input), expected, input);
    }
    // A leading CR is neutralised AND quoted (it is a record separator).
    assert.equal(csvCell("\r=1"), `"'\r=1"`);
  });

  it("leaves real numbers alone, typed or as plain numeric text", () => {
    assert.equal(csvCell(-12), "-12");
    assert.equal(csvCell("-12"), "-12");
    assert.equal(csvCell("+3.5"), "+3.5");
    assert.equal(csvCell("-1e5"), "-1e5");
    assert.equal(csvCell(0), "0");
    assert.equal(csvCell("- 12"), "'- 12");
    assert.equal(csvCell("+1 555 0100"), "'+1 555 0100");
  });

  it("writes blanks for null, undefined and non-finite numbers, and true/false for booleans", () => {
    assert.equal(csvText(null), "");
    assert.equal(csvText(undefined), "");
    assert.equal(csvText(Number.NaN), "");
    assert.equal(csvText(Number.POSITIVE_INFINITY), "");
    assert.equal(csvText(true), "true");
    assert.equal(csvText(false), "false");
  });

  it("keeps unicode intact", () => {
    const out = toCsv(["Titre", "名前"], [["Café crème", "東京 🚀"], ["Ünïcödé, quoted", "ok"]]);
    assert.equal(out, `${CSV_BOM}Titre,名前\r\nCafé crème,東京 🚀\r\n"Ünïcödé, quoted",ok`);
    assert.equal(Buffer.from(out, "utf8").toString("utf8"), out);
  });

  it("writes ragged rows as given", () => {
    assert.equal(toCsv(["a", "b", "c"], [["1"], ["1", "2", "3", "4"]], { bom: false }), "a,b,c\r\n1\r\n1,2,3,4");
  });
});

describe("parseCsv", () => {
  it("reads back what toCsv writes, including quotes, commas, newlines and unicode", () => {
    const headers = ["url", "title, quoted", "note"];
    const rows = [
      ["https://x.example/a?b=1,2", 'He said "go"', "multi\nline"],
      ["https://x.example/é", "東京", "crlf\r\ninside"],
    ];
    const parsed = parseCsv(toCsv(headers, rows));
    assert.deepEqual(parsed.headers, headers);
    assert.deepEqual(parsed.rows, rows);
    assert.equal(parsed.rowCount, 2);
  });

  it("keeps the neutralising apostrophe (it shows the file as written)", () => {
    assert.deepEqual(parseCsv(toCsv(["f"], [["=1+1"]])).rows, [["'=1+1"]]);
  });

  it("counts every record but keeps only maxRows", () => {
    const rows = Array.from({ length: 50 }, (_, i) => [String(i), `r${i}`]);
    const parsed = parseCsv(toCsv(["n", "r"], rows), { maxRows: 20 });
    assert.equal(parsed.rows.length, 20);
    assert.equal(parsed.rowCount, 50);
    assert.deepEqual(parsed.rows[19], ["19", "r19"]);
  });

  it("accepts LF, CRLF and lone CR line ends, and ignores one trailing line break", () => {
    assert.deepEqual(parseCsv("a,b\n1,2\n").rows, [["1", "2"]]);
    assert.deepEqual(parseCsv("a,b\r\n1,2\r\n3,4").rows, [["1", "2"], ["3", "4"]]);
    assert.deepEqual(parseCsv("a,b\r1,2").rows, [["1", "2"]]);
    assert.deepEqual(parseCsv("a,b\n1,").rows, [["1", ""]]);
  });

  it("is forgiving with malformed quotes and empty input", () => {
    assert.deepEqual(parseCsv('h\nab"c').rows, [['ab"c']]);
    assert.deepEqual(parseCsv('h\n"unterminated, still read').rows, [["unterminated, still read"]]);
    assert.deepEqual(parseCsv(""), { headers: [], rows: [], rowCount: 0 });
  });
});

describe("one writer", () => {
  it("no page or route puts a CSV together by hand, where a name from the web could start a formula", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const files = ["app", "components", "lib"].flatMap((dir) => readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" }).map((f) => path.posix.join(dir, f.split(path.sep).join("/"))))
      .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__") && !/^lib\/(?:backup|cleanup)\//.test(f)); // those two write SQL
    // Quotes doubled for a cell, or a CSV handed to the browser as a file.
    const own = files.filter((f) => /replace\(\/"\/g, ['"`]""['"`]\)|new Blob\([^;]*(?:text\/csv|CSV_MIME)/.test(readFileSync(path.join(root, f), "utf8")));
    assert.deepEqual(own.sort(), ["lib/csv.ts", "lib/export.ts"]);
  });
});
