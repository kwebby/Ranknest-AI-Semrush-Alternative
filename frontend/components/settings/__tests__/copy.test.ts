// What Settings says about AI chat on the Claude plan. Chat runs on the server with tools on every
// source now; on the Claude plan they go one per reply through the text protocol, so the words are
// "slower", never the old "answers without live tools". The chat line is the run's own note, word
// for word (TEXT_PROTOCOL_NOTE, read from lib/ai/agent/loop.ts's source so no server module loads),
// and the AI source card is rendered for real: hookRunner runs its effects against a stubbed
// /api/settings/env, then react-dom/server prints it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { mount } from "@/components/dashboard/__tests__/hookRunner";
import { AiModelCard } from "../AiModelCard";
import { CLAUDE_CHAT_LINE, NO_TOOLS_TITLE } from "../plans/logic";
import { resetPlansStore } from "../plans/store";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const STALE = /without (?:live )?tools/i;

const g = globalThis as unknown as { fetch: typeof fetch; window?: unknown };
const saved = { fetch: g.fetch, window: g.window };
afterEach(() => {
  g.fetch = saved.fetch;
  g.window = saved.window;
  resetPlansStore();
});

describe("the Claude plan's words", () => {
  it("the chat line is the run's own note", () => {
    const loop = readFileSync(path.join(frontend, "lib/ai/agent/loop.ts"), "utf8");
    const note = /export const TEXT_PROTOCOL_NOTE =\s*"([^"]+)";/.exec(loop)?.[1];
    assert.ok(note, "TEXT_PROTOCOL_NOTE in loop.ts");
    assert.equal(CLAUDE_CHAT_LINE, note);
    assert.match(CLAUDE_CHAT_LINE, /tools run one at a time/);
  });

  it("no line says the Claude plan answers without tools", () => {
    for (const line of [CLAUDE_CHAT_LINE, NO_TOOLS_TITLE]) assert.doesNotMatch(line, STALE, line);
    assert.doesNotMatch(NO_TOOLS_TITLE, /claude/i, "no plan turns tools off");
  });

  it("the AI source card's footnote says tools run one at a time on the Claude plan", async () => {
    g.window = { addEventListener() {}, removeEventListener() {}, localStorage: { getItem: () => null, setItem() {} } };
    g.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/settings/env")) return Response.json({ present: {}, ai: { provider: "claude", model: "default" } });
      return Response.json({ error: "not_here", message: "Not in this test." }, { status: 503 });
    }) as typeof fetch;
    const h = mount(AiModelCard, {});
    await h.settle();
    const out = renderToStaticMarkup(h.result).replace(/<[^>]+>/g, "").replace(/&rsquo;/g, "’").replace(/\s+/g, " ");
    assert.ok(out.includes("On your Claude plan, AI chat runs tools one at a time, so answers that look things up"), out.slice(-800));
    assert.doesNotMatch(out, STALE);
    h.unmount();
  });

  for (const provider of ["openrouter", "chatgpt"]) it(`the plans ${provider === "openrouter" ? "stay hidden until the user adds one" : "and their terms show once one is in use"}`, async () => {
    g.window = { addEventListener() {}, removeEventListener() {}, localStorage: { getItem: () => null, setItem() {} } };
    g.fetch = (async (input: RequestInfo | URL) =>
      String(input).startsWith("/api/settings/env")
        ? Response.json({ present: {}, ai: { provider, model: "" } })
        : Response.json({ error: "not_here", message: "Not in this test." }, { status: 503 })) as typeof fetch;
    const h = mount(AiModelCard, {});
    await h.settle();
    const out = renderToStaticMarkup(h.result), shown = provider === "chatgpt";
    assert.equal(out.includes("Add my own plan"), !shown);
    assert.equal(out.includes('value="chatgpt"'), shown);
    assert.equal(out.includes("Check the terms first."), shown);
    h.unmount();
  });
});
