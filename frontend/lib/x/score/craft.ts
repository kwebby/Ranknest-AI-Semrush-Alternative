/**
 * Turning measured factors into instructions a writer can act on.
 *
 * The score panel reports findings — "Opening line of ten words or fewer, -22.3%". That is the
 * right language for a readout, and the wrong language for a prompt: a model told a percentage
 * has to infer what to DO about it, and often infers wrong. So the same rows are rendered a
 * second way here, as directives with the evidence attached.
 *
 * Three rules govern what gets through:
 *   1. Only features with a known, detectable behaviour. A lift with no instruction attached
 *      is noise in a prompt.
 *   2. Only rows the gates already passed, which means FDR-corrected and n >= 100.
 *   3. The survivorship caveat rides along, so the model cannot restate a lift as a promise.
 *
 * Pure. Client-safe.
 */

import { X_MODEL } from "./model.data";
import type { XPopulation } from "./types";

/**
 * What each measured feature means in practice.
 *
 * `do` is the instruction when the feature HELPED; `avoid` when it hurt. Written as things a
 * writer can check, not as statistics. Anything absent from this map is deliberately omitted
 * from the prompt: `media_present` for example is a real measured effect but not a writing
 * decision, so telling the model about it would only add noise.
 */
const BEHAVIOUR: Record<string, { do: string; avoid: string }> = {
  single_line: {
    do: "Write the whole post as one unbroken line, with no line breaks at all.",
    avoid: "Do not compress the post into a single unbroken line.",
  },
  tool_named: {
    do: "Name a specific product, tool or company by name in the opening line, not a category.",
    avoid: "Keep brand and product names out of the opening line.",
  },
  colon_in_hook: {
    do: "Use a colon in the opening line to set up what follows.",
    avoid: "Do not use a colon in the opening line.",
  },
  numeral_in_hook: {
    do: "Put a concrete digit in the opening line.",
    avoid: "Keep digits out of the opening line; write the idea in words instead.",
  },
  hook_le_10_words: {
    do: "Keep the opening line to ten words or fewer.",
    avoid: "Make the opening line longer than ten words. Very short hooks measured badly here.",
  },
  allcaps_word: {
    do: "Use one ALL-CAPS word in the opening line for emphasis.",
    avoid: "Do not use ALL-CAPS words.",
  },
  ext_link: {
    do: "Include an off-platform link.",
    avoid:
      "Do not put an external link in the post itself. If a link is required, say so in a reply instead.",
  },
  thread: {
    do: "Write this as the opener of a thread.",
    avoid: "Write this as a self-contained post, not a thread opener.",
  },
  hashtag: { do: "Include a hashtag.", avoid: "Use no hashtags." },
  emoji_4plus: { do: "Use four or more emoji.", avoid: "Use at most a couple of emoji, if any." },
  engagement_bait: {
    do: "Ask for a reply to receive something.",
    avoid: "No reply-gating, no 'comment X and I will send you', no follow-for-more.",
  },
  media_present: { do: "", avoid: "" },
  quote: { do: "Quote another post and add your read on it.", avoid: "" },
  demo: { do: "", avoid: "" },
  question: { do: "", avoid: "" },
};

export interface CraftLine {
  key: string;
  instruction: string;
  reachLift: number;
  savesLift: number | null;
  n: number;
  tiersPositive: number;
  tiersTotal: number;
}

/**
 * The measured guidance for one population, strongest effect first.
 *
 * `lane` decides which column drives the direction. They genuinely disagree — a single
 * unbroken line is the strongest reach factor in the corpus and one of the worst for saves —
 * so writing for the wrong lane produces the opposite of what the user asked for.
 */
export function craftingLines(
  population: XPopulation,
  lane: "reach" | "saves" = "reach",
  limit = 7,
): CraftLine[] {
  const rows = X_MODEL.populations[population]?.features ?? [];
  const out: CraftLine[] = [];

  for (const f of rows) {
    const behaviour = BEHAVIOUR[f.key];
    if (!behaviour) continue;

    const lift = lane === "saves" ? f.savesLift : f.reachLift;
    if (typeof lift !== "number" || lift === 0) continue;

    const instruction = lift > 0 ? behaviour.do : behaviour.avoid;
    if (!instruction) continue;

    out.push({
      key: f.key,
      instruction,
      reachLift: f.reachLift,
      savesLift: f.savesLift,
      n: f.n,
      tiersPositive: f.tiersPositive,
      tiersTotal: f.tiersTotal,
    });
  }

  return out
    .sort((a, b) => {
      const av = Math.abs(lane === "saves" ? (a.savesLift ?? 0) : a.reachLift);
      const bv = Math.abs(lane === "saves" ? (b.savesLift ?? 0) : b.reachLift);
      return bv - av;
    })
    .slice(0, limit);
}

/**
 * The block that goes into a system prompt.
 *
 * Each line is an instruction with its evidence in brackets, because a model given the number
 * as well as the directive weights conflicting instructions more sensibly than one given bare
 * commands. The trade-off note is included whenever a factor points opposite ways across the
 * two lanes — that conflict is the single most important thing about this dataset, and hiding
 * it would make the model confidently wrong for whichever lane it guessed.
 */
export function craftingPrompt(
  population: XPopulation,
  lane: "reach" | "saves" = "reach",
): string {
  const lines = craftingLines(population, lane);
  if (!lines.length) return "";

  const body = lines.map((l) => {
    const primary = lane === "saves" ? l.savesLift : l.reachLift;
    const other = lane === "saves" ? l.reachLift : l.savesLift;
    const tradeoff =
      typeof other === "number" && Math.sign(other) !== Math.sign(primary ?? 0) && Math.abs(other) >= 10
        ? ` Trade-off: this moves ${lane === "saves" ? "reach" : "saves"} the other way, by ${Math.abs(other).toFixed(0)}%.`
        : "";
    return `- ${l.instruction} [measured ${primary! > 0 ? "+" : ""}${primary!.toFixed(0)}% median ${
      lane === "saves" ? "bookmarks" : "likes"
    }, n=${l.n.toLocaleString()}, held in ${l.tiersPositive}/${l.tiersTotal} follower tiers]${tradeoff}`;
  });

  return [
    `HOW TO CRAFT THIS POST — measured on ${X_MODEL.corpusN?.toLocaleString() ?? "21,864"} high-performing posts, ${population} accounts, optimising for ${lane}:`,
    ...body,
    "",
    "These describe posts that ALREADY performed well against each other. They tell you what shape",
    "tended to do better among winners. They are not a prediction and they do not guarantee reach.",
    "Where one of these conflicts with the user's own writing rules, the user's rules win.",
  ].join("\n");
}
