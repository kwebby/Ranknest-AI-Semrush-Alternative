/**
 * The "does this read like AI wrote it?" linter.
 *
 * Two passes over the text: a word/phrase pass (the lists below, or a brand's own
 * blocked list) and a structural pass for the sentence shapes LLMs over-use. Every
 * AI writing feature in RanknestAI also feeds ROBOTIC_WORDS into its prompt as a
 * do-not-use list, so this file is both the detector and the prevention.
 *
 * Changing a word list changes both. Pure functions, no I/O — client-safe.
 */

import type { LintMatch, LintResult } from "./types";

interface RoboticGroup {
  key: string;
  label: string;
  words: string[];
}

const ROBOTIC_GROUPS: RoboticGroup[] = [
  {
    key: "overused",
    label: "Overused single words",
    words: [
      "delve",
      "delves",
      "delving",
      "tapestry",
      "mosaic",
      "kaleidoscope",
      "treasure trove",
      "leverage",
      "utilize",
      "harness",
      "foster",
      "cultivate",
      "bolster",
      "amplify",
      "elevate",
      "unleash",
      "unlock",
      "supercharge",
      "streamline",
      "optimize",
      "maximize",
      "empower",
      "facilitate",
      "illuminate",
      "elucidate",
      "underscore",
      "underscores",
      "showcase",
      "embark",
      "navigate",
      "navigating",
      "unravel",
      "encompass",
      "discern",
      "adhere",
      "conceptualize",
      "revolutionize",
      "resonate",
      "realm",
      "landscape",
      "ecosystem",
      "paradigm",
      "sphere",
      "arena",
      "frontier",
      "testament",
      "endeavor",
      "metamorphosis",
      "synergy",
      "interplay",
      "underpinnings",
      "linchpin",
      "epicenter",
      "vibrant",
      "bustling",
      "thriving",
      "flourishing",
      "burgeoning",
      "nestled",
      "intricate",
      "intricacies",
      "pivotal",
      "crucial",
      "paramount",
      "integral",
      "profound",
      "nuanced",
      "multifaceted",
      "holistic",
      "systemic",
      "robust",
      "seamless",
      "scalable",
      "bespoke",
      "nascent",
      "invaluable",
      "relentless",
      "unwavering",
      "stark",
      "noteworthy",
      "remarkable",
      "compelling",
      "captivating",
      "groundbreaking",
      "transformative",
      "impactful",
      "exemplary",
      "versatile",
      "myriad",
      "plethora",
      "multitude",
      "manifold",
      "unparalleled",
      "glean",
      "strive",
    ],
  },
  {
    key: "phrases",
    label: "AI cliché phrases & openers",
    words: [
      "in today's fast-paced world",
      "in today's digital age",
      "in today's ever-evolving world",
      "in the age of",
      "in the era of",
      "in the realm of",
      "in the world of",
      "in the landscape of",
      "in the ever-evolving landscape",
      "ever-evolving landscape",
      "with the advent of",
      "when it comes to",
      "at the heart of",
      "at its core",
      "at the end of the day",
      "navigating the landscape",
      "navigating the complexities",
      "embark on a journey",
      "embarking on a journey",
      "unlock the potential",
      "unlock the power",
      "unlock the secrets",
      "unleash the power",
      "shed light on",
      "shedding light on",
      "dive into",
      "deep dive",
      "let's delve into",
      "let's take a closer look",
      "let's dive in",
      "it's worth noting that",
      "it is important to note",
      "it's important to remember",
      "it should be noted",
      "it goes without saying",
      "needless to say",
      "rest assured",
      "a testament to",
      "a game changer",
      "game-changing",
      "a game-changer",
      "the transformative power of",
      "the power of",
      "in conclusion",
      "in summary",
      "in essence",
      "to sum up",
      "in closing",
      "to wrap things up",
      "the world of",
      "this article explores",
      "paving the way for",
      "pave the way",
      "push the boundaries",
      "needle in a haystack",
      "the next frontier",
      "the road ahead",
      "rich tapestry",
      "complex interplay",
    ],
  },
  {
    key: "hedging",
    label: "Hedging & filler",
    words: [
      "arguably",
      "essentially",
      "basically",
      "fundamentally",
      "notably",
      "importantly",
      "crucially",
      "interestingly",
      "generally speaking",
      "broadly speaking",
      "indeed",
      "undoubtedly",
      "certainly",
      "in fact",
      "as a matter of fact",
      "to some extent",
      "to a certain extent",
      "in a sense",
      "in many ways",
      "it seems that",
      "it appears that",
      "one could argue",
      "one might argue",
      "it could be said",
      "it's worth mentioning",
      "for all intents and purposes",
      "simply put",
      "to put it simply",
      "in other words",
      "that being said",
      "with that being said",
    ],
  },
  {
    key: "fluff",
    label: "Empty intensifiers & marketing fluff",
    words: [
      "cutting-edge",
      "state-of-the-art",
      "world-class",
      "best-in-class",
      "best-of-breed",
      "next-level",
      "next-generation",
      "revolutionary",
      "groundbreaking",
      "disruptive",
      "powerful",
      "turnkey",
      "mission-critical",
      "industry-leading",
      "market-leading",
      "future-proof",
      "end-to-end",
      "synergistic",
      "dynamic",
      "agile",
      "unmatched",
      "premier",
      "elite",
      "top-tier",
      "supercharged",
      "ai-powered",
      "data-driven",
      "results-driven",
      "customer-centric",
      "value-added",
      "truly unique",
      "highly innovative",
      "incredibly powerful",
      "absolutely essential",
      "extremely helpful",
      "deeply insightful",
      "remarkably effective",
      "innovative",
    ],
  },
  {
    key: "transitions",
    label: "Transition-word overuse",
    words: [
      "moreover",
      "furthermore",
      "additionally",
      "in addition",
      "consequently",
      "accordingly",
      "thus",
      "hence",
      "thereby",
      "as a result",
      "subsequently",
      "similarly",
      "likewise",
      "conversely",
      "on the other hand",
      "on the contrary",
      "in contrast",
      "nevertheless",
      "nonetheless",
      "notwithstanding",
      "firstly",
      "secondly",
      "lastly",
      "first and foremost",
      "ultimately",
      "specifically",
      "namely",
      "alternatively",
      "as such",
      "in light of",
      "to that end",
    ],
  },
];

/** Sentence shapes, not vocabulary — always checked, even against a custom word list. */
const STRUCTURAL_TELLS: { key: string; label: string; re: RegExp }[] = [
  {
    key: "not-just",
    label: "“not just X, it's Y” reframe",
    re: /\b(?:it'?s|this is|that'?s)\s+not\s+just\b/gi,
  },
  { key: "not-only", label: "“not only X but also Y”", re: /\bnot only\b[^.]*?\bbut also\b/gi },
  { key: "whether", label: "“whether you're a X or a Y”", re: /\bwhether you'?re\b/gi },
  { key: "from-to", label: "“from X to Y” sweep", re: /\bfrom\s+\w+\s+to\s+\w+\b/gi },
  {
    key: "isnt-about",
    label: "“isn't about X, it's about Y”",
    re: /\bisn'?t about\b[^.]*?\bit'?s about\b/gi,
  },
  { key: "rhetorical", label: "stacked rhetorical questions", re: /\?\s+(?:[A-Z][^?.!]*\?){2,}/g },
];

/** Flat, de-duplicated, lower-cased — the default blocked list for every property. */
export const ROBOTIC_WORDS: string[] = Array.from(
  new Set(ROBOTIC_GROUPS.flatMap((g) => g.words.map((w) => w.toLowerCase()))),
);

/** word → group label, so a match can say which bucket it came from. */
const CATEGORY_BY_WORD = new Map<string, string>();
for (const group of ROBOTIC_GROUPS) {
  for (const word of group.words) CATEGORY_BY_WORD.set(word.toLowerCase(), group.label);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Count every blocked word/phrase plus the structural tells.
 * Single tokens get \b…\b; phrases match across any run of whitespace so a line break
 * inside "in today's fast-paced world" still counts.
 */
export function lintText(text: string, words: string[] = ROBOTIC_WORDS): LintResult {
  const matches: LintMatch[] = [];
  const wordCount = (text.trim().match(/\S+/g) ?? []).length;

  for (const raw of words) {
    const word = raw.trim();
    if (!word) continue;
    const re = new RegExp(
      /^[\w'-]+$/.test(word) ? `\\b${escapeRegExp(word)}\\b` : escapeRegExp(word).replace(/\\?\s+/g, "\\s+"),
      "gi",
    );
    const count = (text.match(re) ?? []).length;
    if (count > 0) {
      matches.push({ word, category: CATEGORY_BY_WORD.get(word.toLowerCase()) ?? "custom", count });
    }
  }

  for (const tell of STRUCTURAL_TELLS) {
    const count = (text.match(tell.re) ?? []).length;
    if (count > 0) matches.push({ word: tell.label, category: "Structural tell", count });
  }

  matches.sort((a, b) => b.count - a.count);
  const total = matches.reduce((sum, m) => sum + m.count, 0);
  return {
    matches,
    total,
    wordCount,
    density: wordCount ? +((total / wordCount) * 1000).toFixed(1) : 0,
  };
}
