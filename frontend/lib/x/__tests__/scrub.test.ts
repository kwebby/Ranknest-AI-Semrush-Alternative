// Taking a removed post or person out of kept things (../scrub): what goes, what stays, and that nothing
// else is touched.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { REMOVED, scrubber } from "../scrub";

const TEXT = "Never dry leather boots beside an open fire, the glue lets go.";
const ID = "1840000000000000777";
const URL_ = `https://x.com/trailhead/status/${ID}`;
const byPost = scrubber({ ids: new Set([ID]), handles: new Set(), userIds: new Set(), texts: [TEXT] });
const byPerson = scrubber({ ids: new Set([ID]), handles: new Set(["trailhead"]), userIds: new Set(["1002"]), texts: [TEXT] });

describe("a removed post", () => {
  it("leaves lists, whichever way they name it", () => {
    const other = { id: "1840000000000000778", text: "Another post", url: "https://x.com/trailhead/status/1840000000000000778" };
    for (const one of [{ id: ID, text: TEXT }, { tweetId: ID }, { url: URL_ }, { link: `https://twitter.com/trailhead/status/${ID}?s=20` }, { kbUrl: `x:tweet/${ID}` }, { sourceUrl: `https://mobile.x.com/i/status/${ID}/photo/1` }]) {
      assert.deepEqual(byPost.clean({ list: [other, one] }), { list: [other] }, JSON.stringify(one));
    }
  });

  it("leaves text, also where it was cut short or its line breaks were lost", () => {
    for (const [from, to] of [
      [TEXT, REMOVED],
      [`They wrote: "${TEXT}" and more`, `They wrote: "${REMOVED}" and more`],
      [`1. Never dry leather boots beside an open… 2. Laces first`, `1. ${REMOVED} 2. Laces first`],
      [`Never dry leather boots\nbeside an open   fire, the glue lets go. Next`, `${REMOVED} Next`],
      [`See ${URL_}?s=20 for it`, `See ${REMOVED} for it`],
      [`[post](${URL_})`, `[post](${REMOVED})`],
      [`from x:tweet/${ID}, and others`, `from ${REMOVED}, and others`],
    ]) assert.equal(byPost.clean(from), to);
  });

  it("goes from a tool's answer that was kept as JSON in a string, which stays JSON", () => {
    const kept = JSON.stringify({ posts: [{ id: ID, text: TEXT }, { id: "9", text: "Laces first." }], total: 2 });
    assert.deepEqual(JSON.parse(byPost.clean(kept)), { posts: [{ id: "9", text: "Laces first." }], total: 2 });
  });

  it("empties an object something still expects, and drops what's kept under its id", () => {
    assert.deepEqual(byPost.clean({ post: { id: ID, text: TEXT, likes: 4, media: ["https://pictures.example/1.jpg"] }, by: { [ID]: 3, 9: 1 } }), {
      post: { id: "", text: REMOVED, likes: 4, media: [] }, by: { 9: 1 },
    });
  });

  it("a longer number, someone else's words, or a very short post isn't mistaken for it", () => {
    for (const same of [`https://x.com/trailhead/status/${ID}1`, `x:tweet/${ID}9`, "Never dry boots by a fire.", { id: `${ID}0`, text: "Laces" }, { count: 1840 }]) assert.equal(byPost.clean(same), same);
    const short = scrubber({ ids: new Set(), handles: new Set(), userIds: new Set(), texts: ["Yes"] });
    assert.equal(short.clean("Yes, wax them."), "Yes, wax them.");
    assert.equal(short.clean("Yes"), REMOVED);
  });

  it("nothing to take out gives back the very same object", () => {
    const kept = { a: [{ id: "9", text: "Laces first." }], b: '{"c":[1,2]}', d: null, e: 4 };
    assert.equal(byPost.clean(kept), kept);
    assert.equal(byPerson.clean(kept), kept);
  });
});

describe("a removed person", () => {
  it("leaves lists by handle, id or link, and what the app wrote loses their name and links", () => {
    for (const one of [{ handle: "Trailhead", text: "x" }, { authorId: "1002" }, { source: "x", subtitle: "@trailhead" }, { url: "https://x.com/TrailHead" }, { url: "https://x.com/trailhead/status/5" }]) {
      assert.deepEqual(byPerson.clean([one, { handle: "samrivera" }]), [{ handle: "samrivera" }], JSON.stringify(one));
    }
    assert.equal(byPerson.clean("Ask @Trailhead, or search from:trailhead. See https://x.com/trailhead."), `Ask ${REMOVED}, or search ${REMOVED}. See ${REMOVED}`);
    assert.equal(byPerson.clean("@trailheads and mail@trailhead.example and https://x.com/trailheads stay"), "@trailheads and mail@trailhead.example and https://x.com/trailheads stay");
  });

  it("what the user wrote themselves keeps the name, and loses only the posts", () => {
    assert.equal(byPerson.clean(`Thanks @trailhead! ${URL_} https://x.com/trailhead`, "own"), `Thanks @trailhead! ${REMOVED} https://x.com/trailhead`);
    const chat = [{ role: "user", text: "What does @trailhead say?" }, { role: "assistant", text: "@trailhead says wax them." }];
    assert.deepEqual(byPerson.clean(chat), [chat[0], { role: "assistant", text: `${REMOVED} says wax them.` }]);
  });

  it("the same name somewhere else isn't them", () => {
    const other = { source: "reddit", subtitle: "trailhead", label: "trailhead" };
    assert.equal(byPerson.clean([other]).length, 1);
  });

  it("finds the words of posts that were only shown, so they can be found elsewhere", () => {
    assert.deepEqual(byPerson.textsIn([{ source: "x", subtitle: "@trailhead", snippet: TEXT, url: URL_ }, JSON.stringify({ list: [{ handle: "trailhead", text: "Laces first, then the tongue." }] }), { handle: "samrivera", text: "Not theirs at all, really." }]), [TEXT, "Laces first, then the tongue."]);
  });
});
