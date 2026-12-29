// Two rules the code itself must keep, read from the source: picking cut-off checks back up never breaks
// the AI page (GET catches it), and every site icon on the AI pages is drawn `untrusted` (the names and
// sites there come from AI answers and other businesses, so their icons are never asked for by address).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (file: string) => readFileSync(path.join(frontend, file), "utf8");

describe("the AI route", () => {
  it("never lets resuming cut-off checks fail a request", () => {
    const code = read("app/api/local/ai/route.ts");
    const calls = [...code.matchAll(/resumeStale\([^)]*\)(\.catch\()?/g)];
    assert.ok(calls.length >= 2, "GET and POST both resume");
    for (const c of calls) assert.ok(c[1], `not caught: ${c[0]}`);
  });
});

describe("site icons on the AI pages", () => {
  it("are all untrusted", () => {
    for (const file of ["components/local/AiPage.tsx", "components/local/ai/Results.tsx", "components/local/ai/AnswerViewer.tsx", "components/local/ai/PromptEditor.tsx"]) {
      for (const m of read(file).matchAll(/<SiteIcon\b[^>]*>/g)) assert.match(m[0], /\buntrusted\b/, `${file}: ${m[0]}`);
    }
  });
});
