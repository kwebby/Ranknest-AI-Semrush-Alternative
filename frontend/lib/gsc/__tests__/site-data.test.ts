// The browser's half of the site rules (lib/siteData, lib/gsc/ask, components/brand/api), and a check
// that no code picks the first site on its own again.
//
//  - Pages show the route's own words (lib/gsc/refusal, lib/gsc/ask).
//  - Clear's dialog lists what's saved (components/brand/util
//    whatClearRemoves), names the exact property, and components/brand/__tests__/clear.test.ts checks it.
//  - askBrand answers "gone" | "unchecked" | "failed", which each page puts in its own words.
//  - resolveProperty gives the first site only for a read that names none.
//  - The webhook always needs a named site, so nothing uses an account's only site.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { askBrand, explain } from "@/components/brand/api";
import { whatClearRemoves } from "@/components/brand/util";
import { NO_ANSWER, askRoute, problemFrom } from "@/lib/gsc/ask";
import { SITE_REFUSED_EVENT, dataFor, noteSiteError, pickSite } from "@/lib/siteData";
import type { BrandBrain } from "@/lib/brand/types";

const A = { siteUrl: "sc-domain:a.example" };
const B = { siteUrl: "https://b.example/" };

describe("the picker's site (pickSite)", () => {
  it("keeps the user's site while the account has it, and says nothing", () => {
    assert.deepEqual(pickSite([A, B], B.siteUrl, true), { site: B.siteUrl, lost: null });
  });
  it("moves to the first site when theirs is gone, and says which one was lost", () => {
    assert.deepEqual(pickSite([A], B.siteUrl, true), { site: A.siteUrl, lost: B.siteUrl });
    assert.deepEqual(pickSite([], B.siteUrl, true), { site: null, lost: B.siteUrl });
    assert.deepEqual(pickSite([A], "SC-DOMAIN:A.EXAMPLE", true), { site: A.siteUrl, lost: "SC-DOMAIN:A.EXAMPLE" });
  });
  it("loses nothing on a first visit, or while Google isn't connected", () => {
    assert.deepEqual(pickSite([A, B], null, true), { site: A.siteUrl, lost: null });
    assert.deepEqual(pickSite([], B.siteUrl, false), { site: null, lost: null });
  });
});

describe("data under its own site's name (dataFor)", () => {
  const held = { site: A.siteUrl, value: 7 };
  it("shows it for its site only", () => {
    assert.equal(dataFor(held, A.siteUrl), 7);
    for (const other of [B.siteUrl, "SC-DOMAIN:A.EXAMPLE", null, undefined, ""]) assert.equal(dataFor(held, other), null);
    assert.equal(dataFor(null, A.siteUrl), null);
  });
});

describe("what the user is told", () => {
  it("a refused site in the route's own words, and nothing of other errors' raw text", () => {
    const gone = problemFrom({ error: "unknown_property", message: "This Google account doesn't have that site. Nothing was read or changed." }, "Couldn't load it.");
    assert.deepEqual(gone, { text: "This Google account doesn't have that site. Nothing was read or changed.", code: "unknown_property", again: false });
    const unchecked = problemFrom({ error: "sites_unavailable", message: "RanknestAI couldn't check which sites your Google account has. Nothing was read or changed." }, "x");
    assert.match(unchecked.text, /couldn't check/);
    assert.equal(unchecked.again, true, "it can work next time");
    for (const other of [{ error: "fetch_failed", message: "socket hang up at 10.0.0.1" }, { error: "no_permission" }, null, "oops"]) {
      assert.equal(problemFrom(other, "Couldn't load it.").text, "Couldn't load it.");
    }
  });

  it("Brand Voice names the site, and what didn't happen", () => {
    assert.equal(explain("gone", "b.example", "saved"), "b.example isn't connected any more, so nothing was saved.");
    assert.match(explain("unchecked", "b.example", "saved"), /couldn't check.*so nothing was saved/);
  });

  it("Clear lists everything the delete removes", () => {
    const brain = {
      colors: ["#000"],
      fonts: ["Inter"],
      logoUrl: "/logo.png",
      screenshotUrl: "/shot.png",
      tokens: {},
      voice: {},
      designMd: "# design",
      customWords: ["synergy"],
      allowedWords: [],
    } as unknown as BrandBrain;
    const all = whatClearRemoves(brain).join("\n");
    for (const what of ["voice", "colors", "fonts", "logo", "design tokens", "design.md", "blocked words", "content formats", "Brain"]) assert.ok(all.includes(what), what);
  });
});

describe("the event that makes the picker look again, and Brand Voice's requests", () => {
  const g = globalThis as Record<string, unknown>;
  const realFetch = globalThis.fetch;
  const heard: string[] = [];
  const listen = () => {
    const target = new EventTarget();
    target.addEventListener(SITE_REFUSED_EVENT, (e) => heard.push((e as CustomEvent<string>).detail));
    g.window = target;
  };
  afterEach(() => {
    delete g.window;
    globalThis.fetch = realFetch;
    heard.length = 0;
  });
  const answers = (status: number, body: unknown) => {
    globalThis.fetch = (async () => Response.json(body, { status })) as typeof fetch;
  };

  it("is sent only when a site was refused, and names it", () => {
    listen();
    noteSiteError("fetch_failed", A.siteUrl);
    noteSiteError("sites_unavailable", A.siteUrl);
    noteSiteError("unknown_property", null);
    noteSiteError("unknown_property", B.siteUrl);
    assert.deepEqual(heard, [B.siteUrl]);
  });
  it("a refused Brand Voice request is a problem, never an empty brand voice, and the picker looks again", async () => {
    listen();
    answers(404, { error: "unknown_property", message: "x" });
    const answer = await askBrand(B.siteUrl, "/api/brand");
    assert.equal(answer.data, undefined);
    assert.equal(answer.problem, "gone");
    assert.deepEqual(heard, [B.siteUrl]);
  });
  it("an answer for another site isn't shown", async () => {
    answers(200, { property: A.siteUrl, brain: { name: "A" } });
    assert.equal((await askBrand(B.siteUrl, "/api/brand")).problem, "gone");
    answers(200, { property: B.siteUrl, brain: null });
    assert.deepEqual((await askBrand(B.siteUrl, "/api/brand")).data, { property: B.siteUrl, brain: null });
  });
  it("no answer at all is a problem too", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("offline");
    }) as typeof fetch;
    assert.equal((await askBrand(B.siteUrl, "/api/brand")).problem, "failed");
    assert.deepEqual(await askRoute("/api/anything", "x"), { problem: { text: NO_ANSWER, code: null, again: true } });
  });
});

describe("nothing picks the first site on its own", () => {
  const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const files = ["app", "lib", "components"].flatMap((dir) =>
    (readdirSync(path.join(frontend, dir), { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__"))
      .map((f) => path.posix.join(dir, f.split(path.sep).join("/"))),
  );
  /** Code only: comments may say what used to happen. */
  const code = (f: string) => readFileSync(path.join(frontend, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
  const using = (re: RegExp) => files.filter((f) => re.test(code(f))).sort();

  it("it looked at the app's code", () => {
    assert.ok(files.length > 500, `${files.length} files`);
  });
  // Text, not meaning: it catches the ways the old code did it (and their close cousins), under any
  // variable name that ends in .siteUrl or .property. The route tests (./sites, ./routes) check behaviour.
  it("only these take the first of a list of sites, each for a reason its comments give", () => {
    const first = String.raw`(?:\??\.?\[0\]|\??\.(?:at\(0\)|shift\(\)|slice\(0, ?1\)\[0\]))`;
    assert.deepEqual(using(new RegExp(String.raw`\b(?:properties|sites|props|siteList|accountSites)${first}|${first}\s*[?!]?\.siteUrl\b|\bbrains${first}|\bready${first}\.property`)), [
      "components/providers/PropertyProvider.tsx", // the picker itself, which says so when it moves
      "lib/gsc/resolve.ts", // resolveProperty, for a read that names no site
      "lib/siteData.ts", // pickSite
    ]);
  });
  it("only a read that names no site can use the first site", () => {
    assert.deepEqual(using(/\bresolveProperty\(/), ["lib/gsc/resolve.ts"]);
    assert.deepEqual(using(/\bresolveProperty\b/), ["lib/gsc/requestSite.ts", "lib/gsc/resolve.ts"], "siteToRead");
  });
  it("nothing uses an account's only site, not even the webhook", () => {
    assert.deepEqual(using(/\bsiteOrOnlyOne\b|\bfirstProperty\(/), []);
  });
});
