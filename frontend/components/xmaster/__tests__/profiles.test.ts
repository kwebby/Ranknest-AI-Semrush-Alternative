// Each profile's data stays its own: every request names the profile in the address, a slow answer for
// the last profile never shows on this one, and each page starts clean when the profile changes.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { open, profileOf, restore, server } from "./harness";
import { mount } from "@/components/dashboard/__tests__/hookRunner";

const { useXProfile } = await import("../useXProfile");
const { studyTable } = await import("../composer/study");
const { ChatPage } = await import("../ChatPage");
const { ComposerPage } = await import("../ComposerPage");
const { IdeasPage } = await import("../IdeasPage");
const { IndexPage } = await import("../IndexPage");
const { MediaPage } = await import("../MediaPage");
const { OverviewPage } = await import("../OverviewPage");
const { SavedPage } = await import("../SavedPage");
const { SettingsPage } = await import("../SettingsPage");
const { TemplatesPage } = await import("../TemplatesPage");
const { TrackersPage } = await import("../TrackersPage");

afterEach(restore);

describe("the profile a page shows", () => {
  it("is never the last one's, even for a moment", async () => {
    server({ "GET /api/x/accounts": (u) => ({ accounts: [{ role: "owner", handle: u.searchParams.get("property"), followers: 1 }] }) });
    const h = mount(({ handle }: { handle: string }) => useXProfile(handle), { handle: "example_a" });
    await h.settle();
    assert.deepEqual([h.result.profile?.handle, h.result.owner?.handle, h.result.loading], ["example_a", "x:@example_a", false]);
    h.rerender({ handle: "example_b" });
    assert.deepEqual([h.result.profile, h.result.owner, h.result.loading], [null, null, true], "nothing of example_a's while example_b loads");
    await h.settle();
    assert.equal(h.result.profile?.handle, "example_b");
    h.unmount();
  });

  it("isn't replaced by a slow answer for the last one", async () => {
    const slow: (() => void)[] = [];
    server({
      "GET /api/x/profiles": async (u) => {
        const handle = u.searchParams.get("property")!.replace("x:@", "");
        if (handle === "example_a") await new Promise<void>((resolve) => slow.push(resolve));
        return { profile: profileOf(handle) };
      },
    });
    const h = mount(({ handle }: { handle: string }) => useXProfile(handle), { handle: "example_a" });
    h.rerender({ handle: "example_b" });
    await h.settle();
    for (const answer of slow) answer();
    await h.settle();
    assert.deepEqual([h.result.profile?.handle, h.result.loading], ["example_b", false]);
    h.unmount();
  });

  it("stays on screen while it's loaded again after saving", async () => {
    server();
    const h = mount(({ handle }: { handle: string }) => useXProfile(handle), { handle: "example_a" });
    await h.settle();
    const again = h.result.reload();
    assert.equal(h.result.profile?.handle, "example_a");
    assert.equal(h.result.loading, false);
    await again;
    h.unmount();
  });
});

describe("every request", () => {
  /** The only ones that aren't about one profile: shared templates, the study, the image models, and whether live X data is on. */
  const SHARED = /^GET \/api\/(?:x\/(?:templates|model|provider)|image-models)$/;
  const pages = {
    OverviewPage, IdeasPage, SavedPage, TemplatesPage, TrackersPage, IndexPage, ChatPage, MediaPage, SettingsPage,
    ComposerPage: ({ handle }: { handle: string }) => ComposerPage({ handle, study: studyTable() }),
  };
  for (const [name, page] of Object.entries(pages)) {
    it(`${name} asks only for the profile in its address`, async () => {
      const p = await open(page as (props: { handle: string }) => unknown, { handle: "Example_Other" }, { search: name === "IndexPage" ? "view=calendar" : "draft=d1" });
      await p.settle(420);
      const own = p.lines().filter((a) => !SHARED.test(a) && a !== "POST /api/x/score");
      assert.ok(own.length >= 2);
      for (const line of own) assert.match(line, /[?&]property=x%3A%40example_other(?:&|$)/, line);
      p.close();
    });
  }
});

describe("the pages", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..", "app/(app)/ai/x-master/[handle]");
  it("all start clean when the profile changes (`key={handle}`)", () => {
    const files = ["", ...readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)].map((d) => path.join(root, d, "page.tsx"));
    assert.equal(files.length, 10, "overview, and nine more");
    for (const file of files) {
      assert.ok(existsSync(file), file);
      assert.match(readFileSync(file, "utf8"), /<\w+Page key=\{handle\} handle=\{handle\}/, file);
    }
  });
});
