// Every reader of a website's pages goes through fetchSite, which asks the site's robots.txt first. The plain fetchPublic is for
// pictures and files, and for the two places that check robots.txt themselves.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const PLAIN: Record<string, string> = {
  "lib/http/publicUrl.ts": "where they are made",
  "lib/http/robots.ts": "reads robots.txt itself, and is fetchSite",
  "lib/audit/crawl.ts": "asks its own mayRead, which knows the audit's settings",
  "lib/site-icons/store.ts": "the icon a page links to, checked just before",
  "lib/thumbs/files.ts": "pictures",
  "lib/carousels/files.ts": "pictures",
  "lib/brand/export.ts": "pictures",
  "lib/reports/brand/resolve.ts": "a logo",
  "app/api/picture/route.ts": "pictures",
};

it("only pictures, files and the audit's own crawler are read without fetchSite", () => {
  const found = ["lib", "app", "components"].flatMap((dir) => readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" }).map((f) => path.join(dir, f)))
    .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__") && /\bfetchPublic(?:Bytes)?\(/.test(readFileSync(path.join(root, f), "utf8")));
  assert.deepEqual(found.filter((f) => !PLAIN[f]), [], "a page of a website is read with fetchSite (lib/http/robots.ts)");
  assert.deepEqual(Object.keys(PLAIN).filter((f) => !found.includes(f)), [], "no longer needs to be on the list");
});
