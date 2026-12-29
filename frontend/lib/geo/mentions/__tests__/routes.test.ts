// Every old /geo/ai-visibility/discover link lands on the Mentions tab with its query, and nothing in the
// app still points at the old route or says "Discover" for it.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import "./setup";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const discover = await import("../../../../app/(app)/geo/ai-visibility/discover/page");

const landing = async (query: Record<string, string | string[] | undefined>) => {
  try {
    await discover.default({ searchParams: Promise.resolve(query) });
  } catch (err) {
    // next/navigation's redirect() throws; the target is in its digest.
    const digest = String((err as { digest?: string }).digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2];
    throw err;
  }
  throw new Error("did not redirect");
};

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".next") || name === "__tests__") return [];
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(name) ? [p] : [];
  });

describe("old /discover links", () => {
  it("land on Mentions, keeping ?tab= and ?target=", async () => {
    assert.equal(await landing({}), "/geo/ai-visibility/mentions");
    assert.equal(await landing({ tab: "prompts" }), "/geo/ai-visibility/mentions?tab=prompts");
    assert.equal(await landing({ target: "rival.example", tab: "sov" }), "/geo/ai-visibility/mentions?target=rival.example&tab=sov");
    assert.equal(await landing({ target: "a b&c" }), "/geo/ai-visibility/mentions?target=a+b%26c", "escaped, never pasted");
    assert.equal(await landing({ tab: ["a", "b"], x: undefined }), "/geo/ai-visibility/mentions?tab=a&tab=b");
  });

  it("nothing links to the old route any more, and Discover is not a tab", async () => {
    const files = [...walk(path.join(frontend, "app")), ...walk(path.join(frontend, "components")), ...walk(path.join(frontend, "lib"))];
    const offenders = files.filter((f) => !f.endsWith(path.join("discover", "page.tsx")) && readFileSync(f, "utf8").includes("/geo/ai-visibility/discover"));
    assert.deepEqual(offenders, []);
    const shell = readFileSync(path.join(frontend, "components/aivis/track/TrackShell.tsx"), "utf8");
    const sections = shell.slice(shell.indexOf("SECTIONS"), shell.indexOf("const BASE"));
    assert.ok(!/discover/i.test(sections));
    assert.ok(sections.indexOf('"mentions"') > sections.indexOf('key: ""') && sections.indexOf('"mentions"') < sections.indexOf('"keywords"'), "second, right after Overview");
  });
});
