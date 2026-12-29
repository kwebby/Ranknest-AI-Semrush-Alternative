// Who an answer names, and where: a business's name in the many ways answers write it, its website, the
// businesses nobody scanned (bold names, headings, numbered lines, ChatGPT's cards), and their order.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { asBusinessName, coreName, findAll, fold, ignoreWords, leadingNames, namedIn } from "../match";
import { scraperAnswer } from "../parse";
import { BUSINESS, KNOWN, chatGptResult, geminiResult } from "./fixtures";

const you = { key: "you", name: "Bright Smile Dental", domain: "brightsmiledental.example", cid: null, you: true };
const ignore = ignoreWords(BUSINESS);
const found = (text: string, b: { name: string; domain: string | null } = you) => findAll(text, b, ignore).map(([s, e]) => text.slice(s, e));

describe("matching a name", () => {
  it("folds case, accents, & and apostrophes, and leaves LLC-style endings and branch names off", () => {
    assert.equal(fold("Café & Co’s  Bar!"), "cafe and cos bar");
    assert.equal(coreName("BrightSmile Dental, PLLC"), "brightsmile dental");
    assert.equal(coreName("Bright Smile Dental - South Austin"), "bright smile dental");
    assert.equal(coreName("Dr. Kim's Dental Studio LLC"), "dr kims dental studio");
  });

  it("finds the business written many ways, and its website", () => {
    assert.deepEqual(found("Try Bright Smile Dental."), ["Bright Smile Dental"]);
    assert.deepEqual(found("BRIGHT SMILE DENTAL is open"), ["BRIGHT SMILE DENTAL"]);
    assert.deepEqual(found("bright-smile dental"), ["bright-smile dental"]);
    assert.deepEqual(found("BrightSmile Dental, PLLC"), ["BrightSmile Dental"]);
    assert.deepEqual(found("**Bright Smile Dental & Implants**"), ["Bright Smile Dental"]);
    assert.deepEqual(found("See brightsmiledental.example for hours"), ["brightsmiledental.example"]);
    assert.deepEqual(found("Brïght Smíle Dental"), ["Brïght Smíle Dental"]);
  });

  it("doesn't find it inside other words or other names", () => {
    assert.deepEqual(found("Bright Smile Dentalcare is new"), []);
    assert.deepEqual(found("a bright smile for dental patients"), []);
    assert.deepEqual(found("mybrightsmiledental.example.au"), []);
  });

  it("matches names made of common words only when they're written as a name", () => {
    const family = { name: "Family Dental", domain: null };
    assert.deepEqual(found("Try Family Dental on 5th", family), ["Family Dental"]);
    assert.deepEqual(found("a family dental practice", family), []);
    const and = { name: "Smith & Jones Dentistry", domain: null };
    assert.deepEqual(found("Smith and Jones Dentistry", and), ["Smith and Jones Dentistry"]);
  });
});

describe("names nobody scanned", () => {
  it("takes bold names, headings and numbered lines, not generic headings or sentences", () => {
    const text = [
      "### Top picks",
      "1. **Zilker Dental Studio** – cosmetic work",
      "2. Lakeline Smiles: open Saturdays",
      "- **Things to consider**",
      "**Why choose a local dentist?**",
      "## Austin Dentists",
      "3. **Lakeline Smiles North** – a second office",
      "### Start with the problem",
      "**What it costs**",
      "4. Dentist austin guide",
    ].join("\n");
    assert.deepEqual(leadingNames(text, ignore).map((n) => n.name), ["Zilker Dental Studio", "Lakeline Smiles", "Lakeline Smiles North"]);
    assert.equal(asBusinessName("Emergency Dentists", ignore), null);
    assert.equal(asBusinessName("you should call ahead if you can", ignore), null);
    assert.equal(asBusinessName("Check that it's working", ignore), null);
    assert.equal(asBusinessName("Dr. Kim's Dental Studio", ignore), "Dr. Kim's Dental Studio");
    assert.equal(asBusinessName("Smith & Jones Family Dentistry", ignore), "Smith & Jones Family Dentistry");
  });
});

describe("one answer", () => {
  it("puts ChatGPT's cards first, in order, matching known places by website", () => {
    const named = namedIn(scraperAnswer({ result: [chatGptResult("best dentist in austin")] }), [you, ...KNOWN], ignore);
    assert.deepEqual(named.map((n) => [n.name, n.position, n.known]), [
      ["Lone Star Smiles", 1, true],
      ["Bright Smile Dental", 2, true],
      ["Zilker Dental Studio", 3, false],
    ]);
    assert.equal(named[1].you, true);
  });

  it("orders a written list by where each business first appears, one entry each", () => {
    const named = namedIn(scraperAnswer({ result: [geminiResult("best dentist in austin")] }), [you, ...KNOWN], ignore);
    assert.deepEqual(named.map((n) => n.name), ["Capitol Family Dentistry", "Zilker Dental Studio", "Bright Smile Dental"]);
    assert.equal(named.find((n) => n.you)?.position, 3);
  });

  it("counts a card and the same name in the text as one business", () => {
    const named = namedIn({ text: "1. **Zilker Dental Studio** – cosmetic\n2. **Lone Star Smiles**", listed: [{ name: "Zilker Dental Studio", domain: "zilkerdental.example" }] }, [you, ...KNOWN], ignore);
    assert.deepEqual(named.map((n) => [n.name, n.position, n.key]), [["Zilker Dental Studio", 1, "d:zilkerdental.example"], ["Lone Star Smiles", 2, "c:222"]]);
  });

  it("names nobody when the answer names nobody", () => {
    assert.deepEqual(namedIn({ text: "Dentists in Austin vary a lot. Check reviews.", listed: [] }, [you, ...KNOWN], ignore), []);
  });
});
