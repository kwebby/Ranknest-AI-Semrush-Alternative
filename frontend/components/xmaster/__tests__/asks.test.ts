// Nothing in X Master is deleted without asking first: a press on a delete button only opens the question.
// Cancel deletes nothing, and only its own button does. Each question names what goes, in the same words as ever.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { HANDLE, open, restore } from "./harness";

const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { ChatPage } = await import("../ChatPage");
const { IdeasPage } = await import("../IdeasPage");
const { IndexPage } = await import("../IndexPage");
const { MediaPage } = await import("../MediaPage");
const { ProfilesPage } = await import("../ProfilesPage");
const { SavedPage } = await import("../SavedPage");
const { TrackersPage } = await import("../TrackersPage");

afterEach(restore);

type Page = (props: { handle: string }) => unknown;
const CASES: [what: string, page: Page, search: string, button: string | RegExp, title: string, label: string, request: RegExp][] = [
  ["a profile, from its card", (() => ProfilesPage()) as Page, "", /^Delete Name of example_outdoors$/, "Delete Name of example_outdoors?", "Delete everything", /^DELETE \/api\/x\/profiles\?property=x%3A%40example_outdoors$/],
  ["a profile, from its details", (() => ProfilesPage()) as Page, "", "Delete profile", "Delete Name of example_outdoors?", "Delete everything", /^DELETE \/api\/x\/profiles\?/],
  ["an idea, from its card", IdeasPage, "", "Dismiss idea", "Dismiss this idea?", "Dismiss", /^PATCH \/api\/x\/ideas$/],
  ["an idea, from its details", IdeasPage, "view=table", "Dismiss", "Dismiss this idea?", "Dismiss", /^PATCH \/api\/x\/ideas$/],
  ["a saved idea", SavedPage, "show=idea", /^Discard Idea i1$/, "Discard this idea?", "Discard", /^PATCH \/api\/x\/ideas$/],
  ["a draft", SavedPage, "show=draft", /^Discard Draft d1$/, "Delete this draft?", "Discard", /^DELETE \/api\/x\/drafts\?id=d1$/],
  ["a draft, on the board", SavedPage, "view=board", /^Discard Draft d1$/, "Delete this draft?", "Discard", /^DELETE \/api\/x\/drafts\?id=d1$/],
  ["a source", IndexPage, "", "Remove A picture", "Remove A picture?", "Remove source", /^DELETE \/api\/x\/assets\?id=f1$/],
  ["a tracker", TrackersPage, "", "Delete tracker topic k1", "Stop tracking topic k1?", "Stop tracking", /^DELETE \/api\/x\/trackers\?id=k1$/],
  ["a tracker, from its details", TrackersPage, "view=timeline", "Stop tracking", "Stop tracking topic k1?", "Stop tracking", /^DELETE \/api\/x\/trackers\?id=k1$/],
  ["an image", MediaPage, "", "Delete image #1", "Delete this image?", "Delete image", /^DELETE \/api\/x\/assets\?id=f1$/],
  ["an image, from its details", MediaPage, "view=table", "Delete image", "Delete this image?", "Delete image", /^DELETE \/api\/x\/assets\?id=f1$/],
  ["a conversation", ChatPage, "", "Delete conversation #1", "Delete this conversation?", "Delete conversation", /^DELETE \/api\/x\/chats\?id=c1$/],
];

describe("deleting asks first", () => {
  for (const [what, page, search, button, title, label, request] of CASES) {
    it(what, async () => {
      const p = await open(page, { handle: HANDLE }, { search });
      const changes = () => p.lines().filter((a) => !a.startsWith("GET "));

      await p.press(button);
      assert.deepEqual(changes(), [], "the press only asks");
      const asked = p.child(ConfirmDialog) as unknown as { title: string; confirmLabel: string; detail: unknown; onCancel: () => void; onConfirm: () => void };
      assert.deepEqual([asked.title, asked.confirmLabel], [title, label]);
      assert.ok(asked.detail, "it says what goes");
      asked.onCancel();
      await p.settle();
      assert.deepEqual(changes(), [], "Cancel deletes nothing");
      assert.throws(() => p.child(ConfirmDialog), "and closes the question");

      await p.press(button);
      (p.child(ConfirmDialog) as unknown as { onConfirm: () => void }).onConfirm();
      await p.settle();
      assert.equal(changes().length, 1);
      assert.match(changes()[0], request);
      p.close();
    });
  }

  it("dismissing an idea changes that idea, and only that", async () => {
    const p = await open(IdeasPage, { handle: HANDLE });
    await p.press("Dismiss idea");
    (p.child(ConfirmDialog) as unknown as { onConfirm: () => void }).onConfirm();
    await p.settle();
    assert.deepEqual(p.asked.find((a) => a.line.startsWith("PATCH"))?.body, { id: "i1", status: "dismissed" });
    p.close();
  });
});
