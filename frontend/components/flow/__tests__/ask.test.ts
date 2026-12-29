// What AI Flow says when a route refuses (components/flow/ask.ts, and docActions, which Planner's document
// window uses too): the server's own words, never a code, and never an answer that looks like a real
// one. Every answer here is made up. `node components/flow/__tests__/run.mjs ask`
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";

const { ask, jobProblem, messageIn, postJson, startJob } = await import("../ask");
const { runFactCheck, startFlowJob } = await import("../docActions");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers the next requests, and keeps what they sent. */
function answer(status: number, body: unknown) {
  const sent: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return sent;
}
const down = () => {
  globalThis.fetch = (async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch;
};

const GONE = "This Google account doesn't have that site. Nothing was read or changed.";
const UNCHECKED = "RanknestAI couldn't check which sites your Google account has, so nothing was started. Try again.";
const REFUSED: [number, object, string][] = [
  [404, { error: "unknown_property", message: GONE }, GONE],
  [503, { error: "sites_unavailable", message: UNCHECKED }, UNCHECKED],
  [404, { links: [], error: "unknown_property", message: GONE }, GONE],
];

describe("asking a route", () => {
  it("gives its answer when there is one", async () => {
    const sent = answer(200, { links: [] });
    assert.deepEqual(await ask("/api/flow/links", "Otherwise.", postJson({ a: 1 })), { data: { links: [] } });
    assert.deepEqual(sent, [{ url: "/api/flow/links", body: { a: 1 } }]);
  });

  it("gives the server's words when it refuses, even if the answer looks like an empty list", async () => {
    for (const [status, body, words] of REFUSED) {
      answer(status, body);
      assert.deepEqual(await ask("/x", "Otherwise."), { problem: words });
    }
  });

  it("never gives a code, and always gives something to read", async () => {
    for (const body of [{ error: "unknown_property" }, { error: "x", message: "unknown_property" }, { message: "" }, { message: 5 }, { message: null }, "<html>502</html>", "", null, []]) {
      answer(500, body);
      assert.deepEqual(await ask("/x", "Otherwise."), { problem: "Otherwise." }, JSON.stringify(body));
    }
    for (const body of ["not json", "null"]) {
      answer(200, body);
      assert.deepEqual(await ask("/x", "Otherwise."), { problem: "Otherwise." });
    }
    down();
    assert.match((await ask("/x", "Otherwise.")).problem!, /didn’t answer/);
    assert.equal(messageIn({ message: "  Pick another site.  " }), "Pick another site.");
  });
});

describe("starting a job", () => {
  it("gives its id, or why it didn't start", async () => {
    const sent = answer(200, { jobId: "j1", nodeId: null });
    assert.deepEqual(await startJob({ kind: "research", topic: "tents" }), { data: { jobId: "j1" } });
    assert.deepEqual(sent, [{ url: "/api/flow/job", body: { kind: "research", topic: "tents" } }]);
    for (const [status, body, words] of REFUSED) {
      answer(status, body);
      assert.deepEqual(await startJob({}), { problem: words });
    }
    for (const body of [{}, { jobId: "" }, { jobId: 5 }, { error: "no_topic" }]) {
      answer(200, body);
      assert.deepEqual(await startJob({}), { problem: "This couldn’t be started. Try again." });
    }
  });

  it("says in words why one that started didn't finish", () => {
    for (const error of [undefined, null, "", "failed", "lost job", "not_found"]) assert.match(jobProblem(error), /^\S+ \S+.*Try again\.$/, String(error));
    assert.equal(jobProblem("The plan's limit is used up until 5 pm."), "The plan's limit is used up until 5 pm.");
  });
});

describe("the same for Planner's document window (docActions)", () => {
  it("throws the server's words, or a code that the window puts in words itself", async () => {
    for (const [status, body, words] of REFUSED) {
      answer(status, body);
      await assert.rejects(startFlowJob({}), { message: words });
      await assert.rejects(runFactCheck({ property: "sc-domain:a.example", markdown: "Words" }), { message: words });
    }
    const worded: [object, string][] = [[{ error: "no_topic" }, "no_topic"], [{ error: "bad_request" }, "bad_request"], [{ error: "unknown_property" }, "could_not_start"], [{ error: "SQL error near" }, "could_not_start"], [{}, "could_not_start"]];
    for (const [body, code] of worded) {
      answer(400, body);
      await assert.rejects(startFlowJob({}), { message: code });
    }
    answer(200, { jobId: "j1" });
    assert.equal(await startFlowJob({}), "j1");
  });

  it("and the window has words for each of those codes", () => {
    const overlay = readFileSync(new URL("../../planner/DocOverlay.tsx", import.meta.url), "utf8");
    assert.match(overlay, /reason === "could_not_start"[^\n]*\/\^\(no_\|bad_\)\/\.test\(reason\)/);
  });
});

describe("where it shows", () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

  it("every job on the canvas starts through startJob, and says why it didn't", () => {
    const app = read("FlowApp.tsx");
    assert.doesNotMatch(app, /could not start|error: state\.error|fetch\("\/api\/flow\/job", \{/);
    const starts = app.match(/await startJob\(/g) ?? [];
    assert.equal(starts.length, 6);
    assert.equal((app.match(/patchNode\(nodeId, \{ status: "error", error: started\.problem \}\)/g) ?? []).length + (app.match(/return started\.problem;/g) ?? []).length, starts.length);
  });

  it("a save that doesn't move the document says so, and where it still is", () => {
    const app = read("FlowApp.tsx");
    assert.match(app, /basePropertyRef\.current = json\.property \?\? null;/, "where it is comes from the server, never from what was picked");
    assert.match(app, /setNotFiled\(\{ seq: flowSeqRef\.current, message: messageIn\(json\.notFiled\)[^}]*property: json\.property \?\? null \}\)/);
    assert.match(app, /json\.notFiled && picked\?\.before && propertyRef\.current === picked\.property\) selectRef\.current\(picked\.before\)/, "the menu goes back too");
    assert.match(app, /role="alert"[\s\S]{0,400}\{notFiled\.message\}[\s\S]{0,200}It’s still filed under/);
  });

  it("links, formats, models and brands say why they couldn't be loaded, instead of looking empty", () => {
    const full = read("FullScreenEditor.tsx");
    assert.match(full, /problem && !loading && !links\?\.length \? null : links === null \|\| loading/);
    for (const file of ["FullScreenEditor.tsx", "FlowChat.tsx"]) {
      assert.match(read(file), /useFormats\(property\)/, file);
      assert.match(read(file), /\(formatsProblem \?\? "No formats yet\."\)/, file);
      assert.match(read(file), /<ProblemLine onRetry=\{reloadFormats\}/, file);
      assert.doesNotMatch(read(file), /\/api\/brand\/formats/, file);
    }
    assert.match(read("PostImage.tsx"), /\{loadError\} Nothing was spent\./);
    assert.match(read("FlowIndex.tsx"), /why \?\? "Couldn’t make a new document\. Try again\."/);
  });
});
