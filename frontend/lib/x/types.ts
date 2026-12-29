/**
 * Shared shapes for X Master. Client-safe: types and pure helpers only.
 *
 * A PROFILE is the workspace — one owner handle plus its niche, branding, voice, trackers and
 * settings. Everything else hangs off `property` (`x:@handle`), so a user can run a personal
 * account and a company account without their brains bleeding into each other.
 */

/** Every object carries a short quotable number (#12) beside its uuid. */
export interface Seq {
  id: string;
  seq: number;
}

export type BrandingMode = "brand" | "custom";
export type VoiceMode = "manual" | "learned";

export interface XColors {
  primary?: string;
  secondary?: string;
  accent?: string;
  background?: string;
  text?: string;
}

export interface XVoice {
  /** Short adjectives the generator is told to write in. */
  tone: string[];
  /** Sentences the user (or the distiller) wrote describing how they sound. */
  description: string;
  /** Phrases and constructions to avoid, on top of the global robotic-word linter. */
  avoid: string[];
  /** Where it came from, so the UI can say "learned from 87 of your posts". */
  learnedFrom?: { handles: string[]; posts: number } | null;
}

/**
 * Writing rules the generator must obey.
 *
 * These are HOUSE RULES, not corpus findings, and the distinction matters: the fitted model
 * says what measurably out-performed among posts that already did well, while these are the
 * user's own preferences. They are enforced by prompt and by the linter, never presented as
 * evidence.
 */
export interface XWritingRules {
  tone: string;
  /** none = strip them, sparing = at most one, free = as the model sees fit. */
  emojis: "none" | "sparing" | "free";
  /** Arrows and pointers (👇 →) that gesture at the next line. Off by default: they read as
   *  engagement bait, and the corpus measured bait at -28.4%. */
  directionalEmojis: boolean;
  /**
   * Reaction and emotion emoji (😂 🔥 💀 🙃) that carry tone rather than point at something.
   * Separate from directional because they do different work: one is a feeling, the other is a
   * signpost, and plenty of accounts want the first without the second.
   */
  expressiveEmojis: boolean;
  /** Hard cap. The corpus measured 1-2 hashtags at -22.0% and 3-5 at -34.2%, so the default
   *  is zero and 2 is the ceiling the UI allows. */
  maxHashtags: number;
  noEmDash: boolean;
  noEngagementBait: boolean;
  /** Paragraph breaks between beats rather than one wall of text. */
  lineSpacing: boolean;
  /** An opener that earns the scroll-stop, e.g. "Unpopular opinion:". */
  strongOpener: boolean;
  /** When a link is supplied, the closing line must actually use it. */
  ctaIncludesUrl: boolean;
  /** Words the generator must not use. Pre-seeded with the app's robotic-phrasing list. */
  avoidWords: string[];
}

/** Seeded from lib/brand/lint.ts — the same words every other AI writing feature avoids. */
export const DEFAULT_AVOID_WORDS = [
  "delve", "tapestry", "leverage", "utilize", "harness", "foster", "bolster", "elevate",
  "unleash", "unlock", "supercharge", "streamline", "empower", "facilitate", "underscore",
  "showcase", "embark", "navigate", "unravel", "realm", "landscape", "ecosystem", "paradigm",
  "game-changer", "revolutionize", "seamless", "robust", "cutting-edge", "dive in",
  "in today's world", "it's important to note", "the bottom line",
];

export const DEFAULT_WRITING_RULES: XWritingRules = {
  tone: "Direct and concrete. Short sentences. Numbers over adjectives. No hype.",
  emojis: "none",
  directionalEmojis: false,
  expressiveEmojis: false,
  maxHashtags: 0,
  noEmDash: true,
  noEngagementBait: true,
  lineSpacing: true,
  strongOpener: true,
  ctaIncludesUrl: true,
  avoidWords: DEFAULT_AVOID_WORDS,
};

/** What the generator should read about, beyond the account's own posts. */
export interface XIndexingConfig {
  /** Topics the brain should actively cover. Drives web search and idea generation. */
  topics: string[];
  /** Extra description of the niche for retrieval and search context. */
  nicheNotes: string;
  /** Run a web search for fresh context before writing. Costs a call; off by default. */
  webSearch: boolean;
}

export const DEFAULT_INDEXING: XIndexingConfig = {
  topics: [],
  nicheNotes: "",
  webSearch: true,
};

export interface XSettings {
  /** Suggestions refresh cadence. Runs ONLY while the app is open — there is no server to
   *  fire it on a closed laptop, and the UI must say so rather than implying reliability. */
  suggestIntervalMinutes: number;
  suggestEnabled: boolean;
  imagesEnabled: boolean;
  imageModel: string | null;
  imageProvider: "openai" | "openrouter";
  imageAspect: "4:5" | "1:1" | "16:9" | "free";
  imageQuality: "low" | "medium" | "high";
  /**
   * The master image prompt. Supports {tags} filled in at generation time:
   * {post} the post's text, {colors} the brand palette, {niche}, {handle}, {style}.
   */
  imagePrompt: string;
  styleDirection: string;
  /** The writing system prompt. Same {tags} plus {rules} and {voice}. */
  systemPrompt: string;
  rules: XWritingRules;
  indexing: XIndexingConfig;
  /** Which model writes. Null uses the app-wide choice from Settings. */
  writeModel: string | null;
  writeProvider: "openai" | "openrouter" | null;
}

/** Every {tag} the prompt templates understand, for the settings UI to list. */
export const PROMPT_TAGS = [
  { tag: "{post}", what: "The post text being illustrated or written" },
  { tag: "{colors}", what: "The profile's brand colours" },
  { tag: "{niche}", what: "Niche and audience" },
  { tag: "{handle}", what: "The account handle" },
  { tag: "{style}", what: "Style direction from settings" },
  { tag: "{rules}", what: "The writing rules, rendered as a list" },
  { tag: "{voice}", what: "Retrieved samples of how this account writes" },
] as const;

export const DEFAULT_SYSTEM_PROMPT =
  "You write X content for {handle}, whose niche is {niche}.\n\n" +
  "Write in this voice:\n{voice}\n\n" +
  "Rules you must follow:\n{rules}";

export const DEFAULT_SETTINGS: XSettings = {
  suggestIntervalMinutes: 1440,
  suggestEnabled: true,
  imagesEnabled: true,
  imageModel: null,
  imageProvider: "openai",
  // 4:5 is the default because X does NOT crop single images — it caps height at 510px and
  // narrows the block — so 4:5 renders 408x510 against 16:9's 516x290, nearly double the feed
  // height for the same post.
  imageAspect: "4:5",
  imageQuality: "medium",
  imagePrompt:
    "Clean, uncluttered, high contrast. Use the brand colours {colors}. No text, no logos, " +
    "no watermarks, no user-interface chrome. Editorial photography or flat vector " +
    "illustration, never clipart. {style}",
  styleDirection: "",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  rules: DEFAULT_WRITING_RULES,
  indexing: DEFAULT_INDEXING,
  writeModel: null,
  writeProvider: null,
};

/** Render the writing rules as prompt lines. One place, so every generator agrees. */
export function rulesToPrompt(r: XWritingRules): string {
  const out: string[] = [];
  if (r.tone) out.push(`- Tone: ${r.tone}`);
  if (r.lineSpacing) {
    out.push(
      "- Break the post into short paragraphs separated by a blank line. Never write one dense block.",
    );
  }
  if (r.strongOpener) {
    out.push(
      '- Open with a line that earns the stop: a stance, a number, or a claim worth arguing with ' +
        '(for example "Unpopular opinion:", "Nobody says this out loud:"). Then a blank line.',
    );
  }
  out.push(
    r.maxHashtags === 0
      ? "- Use NO hashtags."
      : `- At most ${r.maxHashtags} hashtag${r.maxHashtags === 1 ? "" : "s"}, and only if genuinely useful.`,
  );
  out.push(
    r.emojis === "none"
      ? "- Use no emoji."
      : r.emojis === "sparing"
        ? "- At most one emoji, and only when it carries meaning."
        : "- Emoji are allowed where they help.",
  );
  if (!r.directionalEmojis) out.push("- Never use pointing or arrow emoji (👇 👉 ⬇️ →) to gesture at the next line.");
  out.push(
    r.expressiveEmojis
      ? "- Reaction emoji that carry tone (😂 🔥 💀 🙃) are allowed where the feeling is real."
      : "- No reaction or emotion emoji.",
  );
  if (r.noEmDash) out.push("- Never use em dashes or en dashes. Use a full stop or a comma.");
  if (r.noEngagementBait) out.push('- No engagement bait: no "comment X and I\'ll send you", no reply-gating, no follow-for-more.');
  if (r.ctaIncludesUrl) out.push("- If a link is provided, the closing line must include it as the call to action. If no link is provided, do not invent one.");
  if (r.avoidWords.length) out.push(`- Never use these words or phrases: ${r.avoidWords.join(", ")}.`);
  return out.join("\n");
}

/** Fill {tags} in a prompt template. Unknown tags are left intact so a typo is visible. */
export function fillTags(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, key) => values[key] ?? m);
}

export interface XProfile extends Seq {
  property: string;
  name: string;
  handle: string;
  profileUrl: string | null;
  niche: string | null;
  audience: string | null;
  goals: string | null;
  brandingMode: BrandingMode;
  brandProperty: string | null;
  colors: XColors;
  voiceMode: VoiceMode;
  voice: XVoice | null;
  settings: XSettings;
  onboardingStep: number;
  onboardedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The onboarding wizard, in order. Step 0 is the provider check because every later step
 *  that reads X fails without a working key, and failing at step 4 wastes the user's time. */
export const WIZARD_STEPS = [
  { key: "provider", title: "Connect X data", hint: "Check that it works" },
  { key: "profile", title: "Name this profile", hint: "What to call it" },
  { key: "handle", title: "Your X handle", hint: "The account you post from" },
  { key: "inspiration", title: "Inspiration accounts", hint: "Who you learn from" },
  { key: "niche", title: "Niche & audience", hint: "What you post about" },
  { key: "samples", title: "Your posts", hint: "Paste or upload some, to teach the voice" },
  { key: "branding", title: "Branding", hint: "Colours for images" },
  { key: "voice", title: "Voice", hint: "Write it or learn it" },
  { key: "settings", title: "Settings", hint: "Refresh cadence" },
] as const;

export type WizardStepKey = (typeof WIZARD_STEPS)[number]["key"];

/** The steps a new profile has. Without live X data (lib/x/data-provider) nothing can be looked up, so
 *  there's no key to check and no other account to learn from. */
export const wizardSteps = (live: boolean): readonly (typeof WIZARD_STEPS)[number][] =>
  WIZARD_STEPS.filter((s) => live || (s.key !== "provider" && s.key !== "inspiration"));

export interface XSample extends Seq {
  property: string;
  text: string;
  sourceUrl: string | null;
  note: string | null;
  indexedAt: string | null;
  createdAt: string;
}

export type TrackerKind = "profile" | "topic";

export interface XTracker extends Seq {
  property: string;
  kind: TrackerKind;
  target: string;
  label: string | null;
  enabled: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  lastResult: Record<string, unknown> | null;
  createdAt: string;
}

export interface XTemplate extends Seq {
  slug: string;
  name: string;
  shape: string;
  description: string | null;
  skeleton: string;
  example: string | null;
  bestFormat: string | null;
  reachLift: number | null;
  savesLift: number | null;
  sampleN: number | null;
  /** false = no FDR-corrected backing. The UI must not present it as measured. */
  significant: boolean;
}

export type IdeaSource = "trend" | "news" | "remix" | "reply" | "video" | "gap" | "template";

export interface XIdea extends Seq {
  property: string;
  source: IdeaSource;
  title: string;
  angle: string | null;
  body: string | null;
  shape: string | null;
  evidence: { label: string; url?: string }[];
  relevance: number | null;
  status: "new" | "saved" | "dismissed" | "used";
  saved: boolean;
  templateId: string | null;
  createdAt: string;
}

export type DraftKind = "single" | "thread" | "quote" | "reply";

/**
 * A video's own fields. Its entry's `text` is still the hook and the script together, for everything
 * that reads a draft's words (the planner, publishing, the Brain, AI chat).
 */
export interface XDraftVideo {
  mode: "script" | "showcase";
  hook: string;
  script: string;
  /** "What is on screen", or a showcase's shot list. */
  showcase: string;
}

export interface XDraftTweet {
  text: string;
  assetIds?: string[];
  altText?: string;
  /** Only on a video. Optional: older drafts, and ones saved by AI chat, have only `text`. */
  video?: XDraftVideo;
}

export interface XDraft extends Seq {
  property: string;
  title: string | null;
  kind: DraftKind;
  mediaKind: "text" | "image" | "video";
  tweets: XDraftTweet[];
  status: "draft" | "scheduled" | "posted";
  /** An INTENTION on the planning board. This app creates assets and hands off; it does not
   *  publish. The column exists so adding a scheduler later is additive. */
  scheduledAt: string | null;
  postedAt: string | null;
  score: Record<string, unknown> | null;
  ideaId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What the indexation list shows per row, so "indexed" is never a guess. */
export interface IndexationItem {
  kind: "account" | "sample" | "asset";
  id: string;
  seq: number;
  label: string;
  detail: string | null;
  indexed: boolean;
  indexedAt: string | null;
  /** Already consumed by a draft, so material retrieval skips it. */
  used?: boolean;
  count: number;
}
