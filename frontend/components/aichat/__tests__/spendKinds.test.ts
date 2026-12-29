// Every kind of spend the server can ask about has its words and its icon on the client, so a
// card never falls back to another kind's (a knowledge-base sync's embeddings card used to have
// no kind of its own: it would have read "Costs DataForSEO credits"). The "embeddings" kind
// is the user's OpenAI/OpenRouter key embedding pages in bulk (kb_sync), drawn here as the spend
// card and as the approval card that doubles as one. `node components/aichat/__tests__/run.mjs spendKinds`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Coins, Database } from "lucide-react";

// jiti compiles JSX to the classic React.createElement; the app's own build uses the automatic runtime.
(globalThis as { React?: typeof React }).React = React;

const { SPEND_LABELS } = await import("@/lib/ai/agent/protocol");
const { SPEND_WORDS } = await import("../runState");
const { ConfirmCard, SPEND_ICON, SpendCost } = await import("../ConfirmCard");
type SpendKind = import("@/lib/ai/agent/protocol").SpendKind;

const KINDS = Object.keys(SPEND_LABELS) as SpendKind[];

describe("spend kinds on the client", () => {
  it("every kind the server knows has plain words and an icon of its own", () => {
    assert.ok(KINDS.includes("embeddings"), "the kind is known to the server");
    for (const k of KINDS) {
      assert.ok(SPEND_WORDS[k], `${k} has words`);
      assert.match(SPEND_WORDS[k].short, /^(Costs|Uses) /, k);
      assert.match(SPEND_WORDS[k].cost, /\.$/, k);
      assert.doesNotMatch(JSON.stringify(SPEND_WORDS[k]), /ask again|without asking/i, k);
      assert.ok(SPEND_ICON[k], `${k} has an icon`);
    }
    assert.equal(new Set(KINDS.map((k) => SPEND_WORDS[k].short)).size, KINDS.length, "no two kinds read the same");
  });

  it("embeddings: names the key that pays, with the database icon, never DataForSEO's words", () => {
    assert.equal(SPEND_LABELS.embeddings, "Embeddings (your OpenAI/OpenRouter key)");
    assert.equal(SPEND_WORDS.embeddings.short, "Costs embeddings");
    assert.match(SPEND_WORDS.embeddings.cost, /OpenAI or OpenRouter API key/);
    assert.equal(SPEND_ICON.embeddings, Database);
    assert.notEqual(SPEND_ICON.embeddings, Coins);
  });

  it("the spend card for a knowledge-base sync reads as embeddings", () => {
    const html = renderToStaticMarkup(
      createElement(ConfirmCard, {
        confirm: {
          id: "k7",
          title: "Sync the knowledge base of kelmio.example",
          detail: "Reads up to 500 pages of kelmio.example from its sitemaps and Search Console, and embeds each new or changed page, skipping unchanged ones — at most 500 pages.",
          spend: "embeddings",
          tool: "kb_sync",
        },
        onAnswer: () => {},
      }),
    );
    // The site it names has its icon in front, only one the app already has: the words are the same.
    const words = html.replace(/<span aria-hidden="true" data-site-icon="saved"[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, "");
    assert.match(words, /Sync the knowledge base of kelmio\.example/);
    assert.doesNotMatch(html, /data-site-icon="any"/);
    assert.match(html, /Costs embeddings\.<\/span> Billed to your OpenAI or OpenRouter API key, a small amount for each page it embeds\. It runs only if you approve\./);
    assert.doesNotMatch(html, /DataForSEO/);
    // The icon drawn is the database one (lucide names it in its class).
    assert.match(html, /lucide-database/);
    assert.match(html, /aria-hidden="true"/);
  });

  it("the cost line under an approval card that is also an embeddings spend says the same", () => {
    const html = renderToStaticMarkup(createElement(SpendCost, { spend: "embeddings", id: "c1" }));
    assert.match(html, /^<p id="c1"[^>]*><span class="font-bold">Costs embeddings\.<\/span> Billed to your OpenAI or OpenRouter API key/);
  });
});
