// Someone's own posts, pasted or from a file (../own-posts): what is read from each kind of file, and what
// is said about what's missing. A count nobody gave is never 0.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeOwnPosts, joinOwnPosts, MAX_OWN_POSTS, ownPostsBody, readDate, readOwnPosts } from "../own-posts";

const texts = (r: { posts: { text: string }[] }) => r.posts.map((p) => p.text);

describe("pasted posts", () => {
  it("are one per blank line, or per line of dashes when posts have blank lines of their own", () => {
    assert.deepEqual(texts(readOwnPosts("Wax your boots.\r\n\r\nDry them slowly.\nNever by a fire.\n\n\n")), ["Wax your boots.", "Dry them slowly.\nNever by a fire."]);
    assert.deepEqual(texts(readOwnPosts("First line.\n\nStill the first post.\n---\nThe second.")), ["First line.\n\nStill the first post.", "The second."]);
  });

  it("have no date and no counts, and that is said", () => {
    const r = readOwnPosts("Wax your boots.\n\nDry them slowly.");
    assert.deepEqual([r.posts[0].at, r.posts[0].likes, r.posts[0].views], [null, null, null]);
    assert.equal(describeOwnPosts(r), "2 posts. There are no dates, likes or views here, so they teach the voice but aren’t on the calendar.");
    assert.deepEqual(ownPostsBody(r.posts), { texts: ["Wax your boots.", "Dry them slowly."] });
  });

  it("the same post twice is kept once, and reposts are left out", () => {
    const r = readOwnPosts("One.\n\nOne.\n\nRT @trailhead: Their words.");
    assert.deepEqual([texts(r), r.reposts, r.problem], [["One."], 1, null]);
    assert.match(readOwnPosts("RT @trailhead: Their words.").problem!, /only reposts here/);
    assert.equal(readOwnPosts("  \n ").problem, "There are no posts here.");
  });
});

describe("a CSV", () => {
  it("from X Analytics keeps its dates and counts, whatever order its columns are in", () => {
    const csv = `\uFEFFPost id,Date,Post text,Post Link,Impressions,Likes,Reposts,Replies,Bookmarks\n1840000000000000001,"Tue, Oct 6, 2026","Boots, waxed",https://x.com/a/status/1840000000000000001,"1,204",31,2,0,5\n1840000000000000002,"Wed, Oct 7, 2026",Newer,https://x.com/a/status/1840000000000000002,900,,1,1,0\n`;
    const r = readOwnPosts(csv, "analytics.csv");
    assert.deepEqual(texts(r), ["Newer", "Boots, waxed"], "newest first");
    const { at, id, likes, views, reposts, replies, bookmarks, quotes } = r.posts[1];
    assert.deepEqual({ at, id, likes, views, reposts, replies, bookmarks, quotes }, { at: "2026-10-06", id: "1840000000000000001", likes: 31, views: 1204, reposts: 2, replies: 0, bookmarks: 5, quotes: null });
    assert.equal(r.posts[0].likes, null, "an empty cell isn't 0");
    assert.equal(describeOwnPosts(r), "2 posts.");
  });

  it("without a column of posts says what to do, and reads nothing", () => {
    const r = readOwnPosts("Date,Clicks\n2026-10-06,4\n", "other.csv");
    assert.deepEqual([r.posts, r.problem], [[], "This CSV has no column with the posts. Name it “Post text”, or use the file X Analytics exports."]);
  });
});

describe("X's own archive", () => {
  const tweets = [
    { tweet: { id_str: "1840000000000000011", full_text: "Read this https://t.co/abc &amp; wax https://t.co/pic", created_at: "Tue Oct 06 14:22:05 +0000 2026", favorite_count: "12", retweet_count: "3", entities: { urls: [{ url: "https://t.co/abc", expanded_url: "https://kelmio.example/boots" }], media: [{ url: "https://t.co/pic" }] }, extended_entities: { media: [{ type: "photo" }, { type: "photo" }] } } },
    { tweet: { id_str: "1840000000000000012", full_text: "@someone yes", created_at: "Wed Oct 07 09:00:00 +0000 2026", favorite_count: "1", retweet_count: "0", in_reply_to_status_id_str: "1", extended_entities: { media: [{ type: "video" }] } } },
    { tweet: { id_str: "1840000000000000013", full_text: "RT @trailhead: Their words.", created_at: "Wed Oct 07 10:00:00 +0000 2026" } },
  ];
  it("gives each post its time, its links and its pictures, without X's own short links", () => {
    const r = readOwnPosts(`window.YTD.tweets.part0 = ${JSON.stringify(tweets)}`, "tweets.js");
    assert.deepEqual([r.posts.length, r.reposts], [2, 1]);
    const [reply, post] = r.posts;
    assert.deepEqual([reply.isReply, reply.mediaKind], [true, "video"]);
    assert.deepEqual(
      { text: post.text, at: post.at, kind: post.mediaKind, links: post.extLinks, likes: post.likes, views: post.views },
      { text: "Read this https://kelmio.example/boots & wax", at: "2026-10-06T14:22:05.000Z", kind: "carousel", links: ["https://kelmio.example/boots"], likes: 12, views: null },
    );
    assert.equal(describeOwnPosts(r), "2 posts. 1 repost left out. There are no views here.");
  });

  it("that can't be read says which file to use", () => {
    assert.match(readOwnPosts("window.YTD.tweets.part0 = [ {", "tweets.js").problem!, /data\/tweets\.js/);
    assert.match(readOwnPosts('{"not":"a list"}', "account.json").problem!, /couldn’t be read/);
  });
});

describe("dates", () => {
  it("a day stays a day, a time keeps its zone, and an unclear one isn't guessed", () => {
    for (const [raw, want] of [
      ["2026-10-06", "2026-10-06"], ["Tue, Oct 6, 2026", "2026-10-06"], ["6 Oct 2026", "2026-10-06"], ["2026-10-06 14:22 +0000", "2026-10-06T14:22:00.000Z"],
      ["2026-10-06T14:22:00Z", "2026-10-06T14:22:00.000Z"], ["10/6/2026", null], ["soon", null], ["", null], ["2026-13-40", null],
    ] as const) assert.equal(readDate(raw), want, raw);
  });
});

describe("pasted and uploaded together", () => {
  it("a post in both is kept once, with what the file knows about it", () => {
    const file = readOwnPosts("Date,Post text,Likes\n2026-10-06,Wax your boots.,9\n", "a.csv");
    const both = joinOwnPosts(file, readOwnPosts("Wax your boots.\n\nDry them slowly."));
    assert.deepEqual(both.posts.map((p) => [p.text, p.likes]), [["Wax your boots.", 9], ["Dry them slowly.", null]]);
    const body = ownPostsBody(both.posts);
    assert.deepEqual([body.texts, body.posts?.map((p) => p.at)], [["Dry them slowly."], ["2026-10-06"]]);
  });

  it("only so many are kept, the newest first, and the rest are counted", () => {
    const rows = Array.from({ length: MAX_OWN_POSTS + 20 }, (_, i) => `2026-0${1 + (i % 9)}-${String(1 + (i % 28)).padStart(2, "0")},Post ${i}`);
    const r = readOwnPosts(`Date,Text\n${rows.join("\n")}`, "many.csv");
    assert.deepEqual([r.posts.length, r.over], [MAX_OWN_POSTS, 20]);
    assert.match(describeOwnPosts(r), /^500 posts, the newest of 520\./);
  });
});
