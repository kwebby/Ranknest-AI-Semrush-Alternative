// X Master only reads from X, and only through the data provider (lib/x/data-provider). It never signs in,
// posts, or schedules. A user posts by themselves: the app only opens X with the words ready.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { draft, HANDLE, notFree, open, PROPERTY, restore } from "./harness";

const { ComposerPage } = await import("../ComposerPage");
const { studyTable } = await import("../composer/study");
const { IdeasPage } = await import("../IdeasPage");
const { DayDetails } = await import("../PlannerDetails");

afterEach(restore);

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
function files(dir: string): string[] {
  return readdirSync(path.join(frontend, dir), { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "__tests__" ? [] : files(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}
/** Code without its comments, which may say what it must never do. */
const code = (file: string) => readFileSync(path.join(frontend, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

describe("what reaches X", () => {
  it("goes through one interface, which can only read", () => {
    const source = code("lib/x/data-provider.ts");
    const face = source.slice(source.indexOf("export interface XDataProvider extends XReading {")).split("\n}")[0];
    const methods = [...face.matchAll(/^ {2}(\w+)\??\(/gm)].map(([, name]) => name);
    assert.deepEqual(methods, ["getUser", "getUserPosts", "getPost", "search", "getTrends"]);
    const everything = [...files("lib"), ...files("app"), ...files("components")];
    const picks = everything.filter((file) => /["'](?:@\/lib\/x|\.{1,2})\/providers["'/]/.test(code(file)));
    // Settings shows X's prices beside the token, from the one file that has them.
    const prices = "components/settings/ApiKeysSection.tsx";
    assert.deepEqual(picks.sort(), [prices, "lib/x/data-provider.ts"], "nothing else picks a provider for itself");
    assert.deepEqual([...code(prices).matchAll(/["']([^"']*\/providers[^"']*)["']/g)].map(([, from]) => from), ["@/lib/x/providers/x-api-prices"]);
    // Asking the provider directly, rather than an address of X's.
    for (const file of [...files("lib/x"), ...files("lib/trends"), ...files("app/api/x")]) assert.doesNotMatch(code(file), /fetch\([^)]*(?:twitter|x\.com)/, file);
  });

  it("X's own API is only asked for profiles, posts, searches and trends, and only by its provider", () => {
    const api = code("lib/x/providers/x-api.ts");
    // One request function, without a method or a body, so every request is a GET.
    assert.equal(api.match(/\bfetch\(/g)?.length, 1);
    assert.doesNotMatch(api, /method:|body:|"(?:POST|PUT|PATCH|DELETE)"/);
    assert.deepEqual([...api.matchAll(/["'`](\/2\/[^"'`]*)["'`]/g)].map(([, at]) => at), [
      "/2/users/by/username/${handle}", "/2/users/${user.id}/tweets", "/2/tweets/search/recent", "/2/trends/by/woeid/${Math.round(woeid)}",
    ]);
    assert.deepEqual([...api.matchAll(/https?:\/\/[^\s"'`]+/g)].map(([at]) => at), ["https://api.x.com", "http://127.0.0.1:9000.", "https://x.com/${author.handle}/status/${p.id}", "https://console.x.com"]);
    const others = [...files("lib"), ...files("app"), ...files("components")].filter((file) => /api\.(?:x|twitter)\.com/.test(code(file)));
    assert.deepEqual(others, ["lib/x/providers/x-api.ts"]);
  });

  it("never signs in, posts or schedules", () => {
    for (const file of [...files("components/xmaster"), ...files("app/(app)/ai/x-master"), ...files("app/api/x"), ...files("lib/x")]) {
      // Its addresses are checked above.
      if (file === "lib/x/providers/x-api.ts") {
        assert.doesNotMatch(code(file), /create_|user_login|login_cookies?|oauth|access_token|auth_session|upload_media|auto_?post/i, file);
        continue;
      }
      assert.doesNotMatch(code(file), /create_tweet|user_login|login_cookies?|oauth|access_token|auth_session|\/2\/tweets|api\.(?:x|twitter)\.com|upload_media|auto_?post/i, file);
    }
  });

  it("pages never contact X, and only open its own window for posting", () => {
    const addresses = files("components/xmaster").flatMap((file) =>
      [...code(file).matchAll(/https?:\/\/(?:www\.)?(?:x|twitter)\.com[^\s"'`<]*/g)].map(([address]) => `${path.basename(file)} ${address}`),
    );
    const allowed = /intent\/tweet\?text=|^XWizard\.tsx https:\/\/x\.com\/(?:\$\{h\}|yourhandle)$|^rowItems\.ts https:\/\/x\.com\/(?:\$\{|search\?q=)|^RemoveFromX\.tsx https:\/\/x\.com\/samrivera\/status\/1234567890$|^XLinks\.tsx https:\/\/x\.com\//;
    assert.ok(addresses.length >= 3);
    for (const a of addresses) assert.match(a, allowed);
    for (const file of files("components/xmaster")) assert.doesNotMatch(code(file), /fetch\(\s*["'`]https?:/, file);
  });
});

describe("the handoff to X", () => {
  const WINDOW = "https://x.com/intent/tweet?text=";
  it("opens X with the words ready, and changes nothing here", async () => {
    const day = { drafts: [draft("d1", { tweets: [{ text: "Wet rock & grip" }] })] as never, day: "2026-12-02", property: PROPERTY, author: { name: "A", handle: "a" }, onClose() {}, onEdit() {}, onPlan() {}, onChanged() {} };
    const planner = await open(DayDetails, day);
    await planner.press("Open X");
    assert.deepEqual([planner.opened, planner.lines()], [[`${WINDOW}Wet%20rock%20%26%20grip`], []]);
    planner.close();

    const ideas = await open(IdeasPage, { handle: HANDLE });
    await ideas.press("Copy");
    assert.deepEqual([ideas.opened, notFree(ideas.lines())], [[`${WINDOW}Body`], []]);
    ideas.close();

    const composer = await open(({ handle }: { handle: string }) => ComposerPage({ handle, study: studyTable() }), { handle: HANDLE }, { search: "draft=d1" });
    await composer.settle(420);
    await composer.press("Copy & open X");
    assert.deepEqual([composer.opened, notFree(composer.lines())], [[`${WINDOW}Words`], []]);
    composer.close();
  });
});
