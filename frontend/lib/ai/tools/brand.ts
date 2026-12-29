/**
 * The "brand" tool family — Brand Voice: read, edit, lint, build, formats. Catalog entries: ./meta/brand.ts; services: ./svc/brand.ts
 * (reach them through services()). Registered by ./registry.ts.
 *
 * One Brand Voice per Search Console property (brand_brains, keyed by the property's siteUrl, as
 * the Brand Voice page and /api/brand/* key it). Every tool here works on the chat's own property
 * (ctx.siteUrl) and takes no property argument: a chat about one site never reads or edits
 * another's. An X Master chat has no website property, so it gets the way to the page instead —
 * except brand_lint, which then checks against the built-in robotic-word list.
 *
 * The rules:
 *  - Reading, the formats list and linting are free and change nothing.
 *  - Editing the voice, the words or the switches, and adding or replacing a format, change what
 *    every AI writer for the property produces: each is approved on a card that shows the change
 *    (before → after). Colours and fonts are not editable, here or on the page: a rebuild
 *    re-scrapes them.
 *  - A build reads the user's own site and writes the voice with their AI model: asked first
 *    (where no AI model is set up the page's plain fallback voice is built, which spends nothing —
 *    a rebuild then still asks, since it replaces the voice they have). It runs as a job job_wait
 *    can follow (kind "brand").
 *
 * What comes back from the profile was written by an AI from the user's site: it is framed as
 * data, never as instructions.
 *
 * Server-only.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import type { BrandBrain, BrandUpdate, BrandVoice, ContentFormat, ContentFormatType, FormatSection, FormatSectionKind, LintResult } from "@/lib/brand/types";
import {
  askApproval,
  askToSpend,
  asData,
  bool,
  clean,
  define,
  fitLines,
  hint,
  int,
  isOwnProperty,
  isToolResult,
  list,
  num,
  pickEnum,
  plural,
  rememberJob,
  scopeOf,
  shortDate,
  startDetached,
  status,
  str,
} from "./kit";
import { MAX_WAIT_MS, waitForJob } from "./jobs";
import { services, type ToolServices } from "./services";
import type { ToolArgs, ToolContext, ToolDefinition, ToolParameterProperty, ToolResult } from "./types";

const PAGE = "/brand-voice";

/* ───────────────────────────── the chat's property ───────────────────────────── */

const NO_PROPERTY =
  "Brand Voice belongs to a website property, and this chat has none selected. Pick the site in the header (or open AI chat from it), or use the Brand Voice page.";

/** "kelmio.example" for "sc-domain:kelmio.example" / "https://kelmio.example/". */
const siteName = (siteUrl: string): string => brainScopeOf(siteUrl) || siteUrl;

/** The chat's property, or the hint to return. */
function propertyOf(ctx: ToolContext): string | ToolResult {
  return ctx.siteUrl ? ctx.siteUrl : hint(NO_PROPERTY, PAGE);
}

const voiceOrEmpty = (v: BrandVoice | null): BrandVoice =>
  v ?? { summary: "", tone: [], casing: "", sentenceShape: "", person: "", emoji: "", do: [], dont: [], headlines: [] };

/** The words AI writing avoids for this brand: extracted + the user's own − allowed (the page's rule). */
const activeWords = (s: ToolServices, b: BrandBrain): string[] => s.effectiveBannedWords(b);

/* ───────────────────────────── brand_voice_read ───────────────────────────── */

const listLine = (label: string, items: readonly string[], max = 8, each = 160): string =>
  items.length ? `${label}:\n${items.slice(0, max).map((i) => `  - ${clean(i, each)}`).join("\n")}${items.length > max ? `\n  … ${items.length - max} more` : ""}` : "";

/** The profile as the model reads it: voice first (what writing uses), then words, formats, look. */
function describeBrain(s: ToolServices, b: BrandBrain): string[] {
  const v = b.voice;
  const active = activeWords(s, b);
  const colors = [...(b.colors?.brand ?? []), ...(b.colors?.semantic ?? [])].slice(0, 8);
  const fonts = (b.fonts?.families ?? []).map((f) => `${clean(f.family, 40)} (${f.role})`).slice(0, 4);
  return [
    `Status: ${b.status}${b.builtAt ? `, built ${shortDate(b.builtAt)}` : ""}${b.updatedAt ? `, last changed ${shortDate(b.updatedAt)}` : ""}. Used by AI writing: voice ${b.applyVoice ? "on" : "off"}, blocked words ${b.applyBanned ? "on" : "off"}.`,
    b.oneLiner && b.status !== "error" ? `One-liner: ${clean(b.oneLiner, 240)}` : "",
    v ? `Voice summary: ${clean(v.summary, 500)}` : "No voice rules yet (build the Brand Voice to write them).",
    v?.tone.length ? `Tone: ${v.tone.map((t) => clean(t, 40)).join(", ")}` : "",
    v?.person ? `Person: ${clean(v.person, 120)}` : "",
    v?.casing ? `Casing: ${clean(v.casing, 240)}` : "",
    v?.sentenceShape ? `Sentence shape: ${clean(v.sentenceShape, 240)}` : "",
    v?.emoji ? `Emoji: ${clean(v.emoji, 160)}` : "",
    listLine("Do", v?.do ?? []),
    listLine("Don't", v?.dont ?? []),
    listLine("Sample headlines", v?.headlines ?? [], 5, 120),
    `Blocked words in force (${active.length}): ${active.slice(0, 40).map((w) => clean(w, 40)).join(", ") || "none"}${active.length > 40 ? ", …" : ""}`,
    b.customWords.length ? `Added by the user: ${b.customWords.slice(0, 20).map((w) => clean(w, 40)).join(", ")}` : "",
    b.allowedWords.length ? `Allowed (not blocked): ${b.allowedWords.slice(0, 20).map((w) => clean(w, 40)).join(", ")}` : "",
    `Formats: ${b.formats.map((f) => clean(f.name, 40)).join(", ") || "the built-in ones"} (brand_formats list shows their sections).`,
    colors.length ? `Colours (read-only): ${colors.map((c) => `${c.hex}${c.name ? ` ${clean(c.name, 30)}` : ""}${c.role ? ` (${clean(c.role, 20)})` : ""}`).join(", ")}` : "",
    fonts.length ? `Fonts (read-only): ${fonts.join(", ")}` : "",
  ].filter(Boolean);
}

const readTool = define("brand_voice_read", { type: "object", properties: {} }, async (_args, ctx) => {
  const property = propertyOf(ctx);
  if (typeof property !== "string") return property;
  const s = services();
  const b = await s.getBrain(property).catch(() => null);
  const site = siteName(property);
  if (!b || (b.status === "empty" && !b.voice)) {
    return hint(
      `${site} has no Brand Voice yet.`,
      PAGE,
      "Say so. brand_voice_build builds one from the live site (it asks before using the AI model), or the user can build it on the Brand Voice page.",
    );
  }
  if (b.status === "building") return hint(`The Brand Voice of ${site} is being built right now. Read it again when the build finishes.`, PAGE);
  if (b.status === "error" && !b.voice) {
    return hint(`The last Brand Voice build for ${site} failed${b.oneLiner ? `: ${clean(b.oneLiner, 160)}` : ""}.`, PAGE, "brand_voice_build can try again (asked first).");
  }
  return {
    raw: { property: site, status: b.status, builtAt: b.builtAt },
    summary: {
      headline: `${clean(b.name, 60)}'s Brand Voice${b.status === "ready" ? "" : ` (${b.status})`} — ${b.voice?.tone.slice(0, 4).map((t) => clean(t, 24)).join(", ") || "no voice rules yet"}`,
      metrics: [
        { label: "Blocked words", value: int(activeWords(s, b).length) },
        { label: "Formats", value: int(b.formats.length) },
        { label: "Voice in writing", value: b.applyVoice ? "on" : "off" },
      ],
      note: asData(`The Brand Voice of ${site} (AI-written from the site, edited by the user)`, describeBrain(s, b).join("\n")),
      link: { href: PAGE, label: "Open Brand Voice" },
    },
  };
});

/* ───────────────────────────── brand_voice_update ───────────────────────────── */

/** An approved change whose subject the user changed while the card was open: nothing is saved. */
const changedMeanwhile = (what: string): ToolResult =>
  hint(
    `Not saved: ${what} changed while the card was open — ask again to see the current version.`,
    PAGE,
    "Nothing was saved, so the user's newer changes are kept. Say so in one line; read it again (brand_voice_read or brand_formats list) before proposing the change again.",
  );

const VOICE_TEXT: { arg: string; key: Exclude<keyof BrandVoice, "tone" | "do" | "dont" | "headlines">; label: string; max: number }[] = [
  { arg: "summary", key: "summary", label: "Summary", max: 600 },
  { arg: "person", key: "person", label: "Person", max: 120 },
  { arg: "casing", key: "casing", label: "Casing", max: 300 },
  { arg: "sentence_shape", key: "sentenceShape", label: "Sentence shape", max: 300 },
  { arg: "emoji", key: "emoji", label: "Emoji", max: 200 },
];
const VOICE_LISTS: { arg: string; key: "tone" | "do" | "dont" | "headlines"; label: string; max: number; each: number }[] = [
  { arg: "tone", key: "tone", label: "Tone", max: 12, each: 40 },
  { arg: "do", key: "do", label: "Do", max: 20, each: 240 },
  { arg: "dont", key: "dont", label: "Don't", max: 20, each: 240 },
  { arg: "headlines", key: "headlines", label: "Sample headlines", max: 12, each: 160 },
];

const updateParams: Record<string, ToolParameterProperty> = {
  name: { type: "string", description: "The brand's display name." },
  summary: { type: "string", description: "The voice summary: one or two sentences on the personality." },
  tone: { type: "array", items: { type: "string" }, description: "Tone adjectives; replaces the list." },
  person: { type: "string", description: "you-first, we-first or neutral." },
  casing: { type: "string", description: "Headline, CTA and body casing conventions." },
  sentence_shape: { type: "string", description: "Sentence rhythm and length." },
  emoji: { type: "string", description: "The emoji policy." },
  do: { type: "array", items: { type: "string" }, description: "Do rules; replaces the list." },
  dont: { type: "array", items: { type: "string" }, description: "Don't rules; replaces the list." },
  headlines: { type: "array", items: { type: "string" }, description: "Sample headlines; replaces the list." },
  block_add: { type: "array", items: { type: "string" }, description: "Words or phrases to block (added to the user's own list)." },
  block_remove: { type: "array", items: { type: "string" }, description: "Blocked words to stop blocking (the user's own are removed; extracted ones are allowed, as on the page)." },
  allowed_remove: { type: "array", items: { type: "string" }, description: "Allowed words to block again." },
  apply_voice: { type: "boolean", description: "Whether AI writing uses the voice." },
  apply_banned: { type: "boolean", description: "Whether AI writing avoids the blocked words." },
};

/** Trimmed, de-duplicated (case-insensitively, first spelling wins), bounded — the update route's wordList. */
function wordsOf(value: unknown, max = 50): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of list(value, max * 2)) {
    const word = clean(w, 60);
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push(word);
  }
  return out.slice(0, max);
}

const lower = (words: readonly string[]) => new Set(words.map((w) => w.toLowerCase()));
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const shown = (items: readonly string[]) => (items.length ? items.map((i) => `“${i}”`).join(", ") : "(none)");

interface Planned {
  patch: BrandUpdate;
  /** Markdown lines for the card: what changes, before → after. */
  card: string[];
  /** Plain lines for the model. */
  said: string[];
}

/** What the call would change, against the profile as it is now. Nothing for a field already so. */
function planUpdate(args: ToolArgs, b: BrandBrain): Planned | string {
  const patch: BrandUpdate = {};
  const card: string[] = [];
  const said: string[] = [];

  const name = clean(args.name, 80);
  if (name && name !== b.name) {
    patch.name = name;
    card.push(`**Name**\n- Before: ${clean(b.name, 80)}\n- After: ${name}`);
    said.push(`name → ${name}`);
  }

  const voice = voiceOrEmpty(b.voice);
  const next: BrandVoice = { ...voice, tone: [...voice.tone], do: [...voice.do], dont: [...voice.dont], headlines: [...voice.headlines] };
  let voiceChanged = false;
  // A field the model left out — or sent as null, as models do for unused options — stays as it is.
  for (const f of VOICE_TEXT) {
    if (args[f.arg] === undefined || args[f.arg] === null) continue;
    const value = clean(args[f.arg], f.max);
    if (value === voice[f.key]) continue;
    next[f.key] = value;
    voiceChanged = true;
    card.push(`**${f.label}**\n- Before: ${voice[f.key] ? clean(voice[f.key], f.max) : "(empty)"}\n- After: ${value || "(empty)"}`);
    said.push(`${f.label.toLowerCase()} changed`);
  }
  for (const f of VOICE_LISTS) {
    if (args[f.arg] === undefined || args[f.arg] === null) continue;
    const value = list(args[f.arg], f.max).map((i) => clean(i, f.each)).filter(Boolean);
    if (sameList(value, voice[f.key])) continue;
    next[f.key] = value;
    voiceChanged = true;
    card.push(`**${f.label}**\n- Before: ${shown(voice[f.key].map((i) => clean(i, f.each)))}\n- After: ${shown(value)}`);
    said.push(`${f.label.toLowerCase()} replaced (${plural(value.length, "item")})`);
  }
  if (voiceChanged) {
    // The page shows no voice editor until a build wrote one: nothing to edit yet.
    if (!b.voice) return "This Brand Voice has no voice rules yet. Build it first (brand_voice_build, asked first), then edit the rules.";
    patch.voice = next;
  }

  // Blocked words, the Words tab's way: the active list is extracted + the user's own − allowed.
  const add = wordsOf(args.block_add ?? args.blockAdd);
  const remove = wordsOf(args.block_remove ?? args.blockRemove);
  const unallow = wordsOf(args.allowed_remove ?? args.allowedRemove);
  if (add.length || remove.length || unallow.length) {
    let custom = [...b.customWords];
    let allowed = [...b.allowedWords];
    const extracted = lower(b.bannedWords);
    const blocked: string[] = [];
    const freed: string[] = [];
    const reblocked: string[] = [];
    for (const w of add) {
      const key = w.toLowerCase();
      // An allowed word is blocked again by dropping the allow; a word on neither list joins the
      // user's own (what the page's "add" does). One already in force changes nothing.
      const wasAllowed = lower(allowed).has(key);
      if (wasAllowed) allowed = allowed.filter((a) => a.toLowerCase() !== key);
      const listed = extracted.has(key) || lower(custom).has(key);
      if (!listed) custom.push(w);
      if (wasAllowed || !listed) blocked.push(w);
    }
    for (const w of remove) {
      const key = w.toLowerCase();
      if (lower(custom).has(key)) {
        custom = custom.filter((c) => c.toLowerCase() !== key);
        if (extracted.has(key) && !lower(allowed).has(key)) allowed.push(w);
        freed.push(w);
      } else if (extracted.has(key) && !lower(allowed).has(key)) {
        allowed.push(w);
        freed.push(w);
      }
    }
    for (const w of unallow) {
      const key = w.toLowerCase();
      if (!lower(allowed).has(key)) continue;
      allowed = allowed.filter((a) => a.toLowerCase() !== key);
      if (extracted.has(key) || lower(custom).has(key)) reblocked.push(w);
    }
    if (!sameList(custom, b.customWords)) patch.customWords = custom;
    if (!sameList(allowed, b.allowedWords)) patch.allowedWords = allowed;
    if (patch.customWords || patch.allowedWords) {
      const lines = [
        blocked.length ? `- Block: ${shown(blocked)}` : "",
        freed.length ? `- Stop blocking: ${shown(freed)}` : "",
        reblocked.length ? `- Block again (no longer allowed): ${shown(reblocked)}` : "",
      ].filter(Boolean);
      card.push(`**Blocked words**\n${lines.join("\n") || "- Lists tidied (no change to what is blocked)"}`);
      said.push(`blocked words: ${[blocked.length && `${blocked.length} blocked`, freed.length && `${freed.length} unblocked`, reblocked.length && `${reblocked.length} blocked again`].filter(Boolean).join(", ") || "lists tidied"}`);
    }
  }

  for (const [arg, key, label] of [
    ["apply_voice", "applyVoice", "Use the voice in AI writing"],
    ["apply_banned", "applyBanned", "Avoid the blocked words in AI writing"],
  ] as const) {
    if (typeof args[arg] !== "boolean" && args[arg] !== "true" && args[arg] !== "false") continue;
    const value = bool(args[arg], b[key]);
    if (value === b[key]) continue;
    patch[key] = value;
    card.push(`**${label}**\n- Before: ${b[key] ? "on" : "off"}\n- After: ${value ? "on" : "off"}`);
    said.push(`${label.toLowerCase()} ${value ? "on" : "off"}`);
  }

  if (!card.length) return "";
  return { patch, card, said };
}

const updateTool = define("brand_voice_update", { type: "object", properties: updateParams }, async (args, ctx) => {
  const property = propertyOf(ctx);
  if (typeof property !== "string") return property;
  const s = services();
  const site = siteName(property);
  const b = await s.getBrain(property).catch(() => null);
  if (!b) return hint(`${site} has no Brand Voice yet, so there is nothing to edit.`, PAGE, "brand_voice_build builds one (asked first).");
  // A build that finishes would overwrite a voice edit made while it runs.
  if (b.status === "building") return hint(`The Brand Voice of ${site} is being built right now. Edit it once the build has finished.`, PAGE);
  const planned = planUpdate(args, b);
  if (typeof planned === "string") {
    return hint(planned || `Nothing to change: ${clean(b.name, 60)}'s Brand Voice already says that.`, PAGE, planned ? undefined : "Say so in one line.");
  }

  const answer = await askApproval(ctx, {
    title: `Update ${clean(b.name, 60)}'s Brand Voice?`,
    detail: `Every AI writer for ${site} uses it from the next piece (AI Flow, carousels, chat). Only the changes below are made.`,
    preview: { title: `${clean(b.name, 60)} — changes`, markdown: planned.card.join("\n\n"), href: PAGE },
    approveLabel: "Save changes",
    allowRevise: false,
  });
  if (isToolResult(answer)) return answer;

  // The card can wait an hour, and the user may edit the Brand Voice page meanwhile. The change is
  // planned again on the profile as it is now: when the card would read differently (a field it
  // changes was edited, the profile is being rebuilt), nothing is saved. Otherwise the patch is the
  // one built on the current profile — the user's edits to the other fields and words are kept —
  // and it is written only onto that version (ifUpdatedAt).
  const now = await s.getBrain(property).catch(() => null);
  const again = now && now.status !== "building" ? planUpdate(args, now) : null;
  if (!now || !again || typeof again === "string" || again.card.join("\n\n") !== planned.card.join("\n\n")) {
    return changedMeanwhile(`${clean(b.name, 60)}'s Brand Voice`);
  }
  let after: BrandBrain | null;
  try {
    after = await s.updateBrain(property, again.patch, { ifUpdatedAt: now.updatedAt });
  } catch (err) {
    if ((err as Error)?.message === "stale") return changedMeanwhile(`${clean(b.name, 60)}'s Brand Voice`);
    after = null;
  }
  if (!after) return hint("Couldn't save the Brand Voice: the database is not available right now. Nothing changed.", PAGE);
  // Refreshes the build's Brain node (renamed, tone edited) — an edit is not a new build.
  s.recordBrandVoice(after);
  return {
    raw: { property: site, changed: Object.keys(again.patch) },
    summary: {
      headline: `Updated ${clean(after.name, 60)}'s Brand Voice: ${planned.said.join("; ")}`.slice(0, 280),
      note: fitLines([
        `Saved after the user approved it. ${after.applyVoice ? "AI writing for this property uses the voice from the next piece." : "AI writing does not use the voice while its switch is off."}`,
        "Colours and fonts were not touched (they are read-only; a rebuild re-scrapes them).",
      ]),
      link: { href: PAGE, label: "Open Brand Voice" },
    },
  };
});

/* ───────────────────────────── brand_formats ───────────────────────────── */

/** What the Formats tab's editor offers (wider than the built-ins' own types). */
const FORMAT_TYPES = ["blog", "landing", "pricing", "social_linkedin", "social_x", "social_instagram", "email", "custom"] as const;
const SECTION_KINDS = ["intro", "h2", "body", "faq", "cta", "custom"] as const;
const MAX_FORMATS = 40;
const MAX_SECTIONS = 20;

const formatParam: ToolParameterProperty = {
  type: "object",
  description: "upsert: the format. Same id (or name) as an existing one replaces it; otherwise it is added.",
  properties: {
    id: { type: "string", description: "An existing format's id to replace (from list); omit for a new one." },
    name: { type: "string", description: "Display name, e.g. 'Comparison post'." },
    type: { type: "string", enum: FORMAT_TYPES, description: "What it is for (default custom)." },
    is_social: { type: "boolean", description: "A single short social piece rather than long-form (default: true for social_* types)." },
    max_chars: { type: "number", description: "Optional character limit (social)." },
    notes: { type: "string", description: "Optional constraints note." },
    sections: {
      type: "array",
      description: "The sections in order (1–20).",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: SECTION_KINDS, description: "intro, h2, body, faq, cta or custom." },
          heading: { type: "string", description: "The heading, or a {{placeholder}}." },
          guidance: { type: "string", description: "What the writer must do in this section." },
          min_words: { type: "number", description: "Optional minimum words." },
        },
        required: ["kind", "heading", "guidance"],
      },
    },
  },
  required: ["name", "sections"],
};

/** A format as the model reads it, and as the approval card shows it. */
function formatLines(f: ContentFormat): string[] {
  const c = f.constraints;
  return [
    `**${clean(f.name, 80)}** [${clean(f.id, 40)}] — ${f.type}, ${f.isSocial ? "social" : "long-form"}${c?.maxChars ? `, ≤ ${int(c.maxChars)} chars` : ""}${c?.notes ? ` — ${clean(c.notes, 200)}` : ""}`,
    ...f.sections.map((sec, i) => `${i + 1}. [${sec.kind}] ${clean(sec.heading, 120)}${sec.minWords ? ` (≥ ${sec.minWords} words)` : ""} — ${clean(sec.guidance, 300)}`),
  ];
}

const uid = (prefix: string, i: number): string => `${prefix}_${Date.now().toString(36)}${i.toString(36)}`;

/** The format the model passed, validated the way the editor builds one; or why not. */
function formatOf(value: unknown, existing: ContentFormat | null): ContentFormat | string {
  const v = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const name = clean(v.name, 80) || existing?.name || "";
  if (!name) return "The format needs a name.";
  const type = pickEnum(v.type, FORMAT_TYPES, (existing?.type as (typeof FORMAT_TYPES)[number] | undefined) ?? "custom");
  const raw = Array.isArray(v.sections) ? v.sections : [];
  if (!raw.length) return "The format needs at least one section (kind, heading, guidance).";
  if (raw.length > MAX_SECTIONS) return `A format holds at most ${MAX_SECTIONS} sections; this one has ${raw.length}.`;
  const sections: FormatSection[] = [];
  for (const [i, r] of raw.entries()) {
    const sec = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const heading = clean(sec.heading, 160);
    const guidance = clean(sec.guidance, 600);
    if (!heading || !guidance) return `Section ${i + 1} needs a heading and guidance.`;
    const min = sec.min_words ?? sec.minWords;
    sections.push({
      id: existing?.sections[i]?.id ?? uid("sec", i),
      // The editor's extra "custom" kind is stored as it saves it.
      kind: pickEnum(sec.kind, SECTION_KINDS, "body") as FormatSectionKind,
      heading,
      guidance,
      ...(min !== undefined && min !== null && min !== "" ? { minWords: num(min, 0, 0, 5000) } : {}),
    });
  }
  const maxChars = v.max_chars ?? v.maxChars;
  const notes = clean(v.notes, 300);
  return {
    id: existing?.id ?? uid("fmt", 0),
    name,
    type: type as ContentFormatType,
    isSocial: bool(v.is_social ?? v.isSocial, type.startsWith("social_")),
    ...(maxChars !== undefined || notes ? { constraints: { ...(maxChars !== undefined ? { maxChars: num(maxChars, 280, 1, 100_000) } : {}), ...(notes ? { notes } : {}) } } : {}),
    sections,
  };
}

const formatsTool = define(
  "brand_formats",
  {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "upsert"], description: "list (default) or upsert." },
      format: formatParam,
    },
  },
  async (args, ctx) => {
    const property = propertyOf(ctx);
    if (typeof property !== "string") return property;
    const s = services();
    const site = siteName(property);
    const formats = await s.getFormats(property).catch(() => [] as ContentFormat[]);
    const action = pickEnum(args.action, ["list", "upsert"] as const, args.format ? "upsert" : "list");

    if (action === "list") {
      return {
        raw: { property: site, formats: formats.length },
        summary: {
          headline: `${plural(formats.length, "content format")} for ${site}`,
          table: { columns: ["Format", "Type", "Sections"], rows: formats.slice(0, 8).map((f) => [clean(f.name, 60), f.type, f.sections.length]) },
          note: asData(`Content formats of ${site}`, formats.map((f) => formatLines(f).join("\n")).join("\n\n"), 2700),
          link: { href: PAGE, label: "Open Brand Voice" },
        },
      };
    }

    const v = (args.format && typeof args.format === "object" ? args.format : {}) as Record<string, unknown>;
    const wantId = clean(v.id, 80);
    const wantName = clean(v.name, 80).toLowerCase();
    const existing = formats.find((f) => (wantId && f.id === wantId) || (!wantId && wantName && f.name.toLowerCase() === wantName)) ?? null;
    if (wantId && !existing) return hint(`No format with id "${wantId}" for ${site}. brand_formats list shows the ids; omit id to add a new format.`);
    const format = formatOf(args.format, existing);
    if (typeof format === "string") return hint(`Not saved: ${format}`);
    if (!existing && formats.length >= MAX_FORMATS) return hint(`${site} already has ${MAX_FORMATS} formats. Replace one (pass its id) instead.`, PAGE);

    const after = formatLines(format).join("\n");
    const answer = await askApproval(ctx, {
      title: existing ? `Replace the “${clean(existing.name, 60)}” format?` : `Add the “${clean(format.name, 60)}” format?`,
      detail: `AI Flow writes ${site}'s ${format.isSocial ? "posts" : "pieces"} into it when this format is picked.`,
      preview: { title: format.name, markdown: existing ? `### Before\n${formatLines(existing).join("\n")}\n\n### After\n${after}` : after, href: PAGE },
      approveLabel: existing ? "Replace format" : "Add format",
      allowRevise: false,
    });
    if (isToolResult(answer)) return answer;

    // Upserted into the list as it is NOW, not the copy read before the card: a format the user
    // added or edited on the page meanwhile stays. The one this call replaces (or the name it adds)
    // must still be what the card showed, else nothing is saved.
    const current = await s.getFormats(property).catch(() => null);
    if (!current) return hint("Couldn't save the format: the database is not available right now. Nothing changed.", PAGE);
    const there = current.find((f) => f.id === format.id || f.name.toLowerCase() === format.name.toLowerCase()) ?? null;
    const unchanged = existing ? !!there && there.id === existing.id && JSON.stringify(there) === JSON.stringify(existing) : !there;
    if (!unchanged) return changedMeanwhile(`${site}'s formats`);
    if (!existing && current.length >= MAX_FORMATS) return hint(`${site} already has ${MAX_FORMATS} formats. Replace one (pass its id) instead.`, PAGE);
    const next = existing ? current.map((f) => (f.id === existing.id ? format : f)) : [...current, format];
    await s.saveFormats(property, next);
    return {
      raw: { property: site, formatId: format.id, replaced: !!existing },
      summary: {
        headline: `${existing ? "Replaced" : "Added"} the “${clean(format.name, 60)}” format for ${site} (${plural(format.sections.length, "section")})`,
        note: `Saved after the user approved it, as id "${format.id}". AI Flow offers it when writing for ${site}.`,
        link: { href: PAGE, label: "Open Brand Voice" },
      },
    };
  },
);

/* ───────────────────────────── brand_lint ───────────────────────────── */

/** The longest text one check reads. */
const LINT_MAX = 200_000;

/** The text of an AI Flow canvas's documents (its content nodes), as the canvas stores them. */
function flowText(nodes: readonly Record<string, unknown>[]): string {
  return nodes
    .map((n) => (n.data && typeof n.data === "object" ? (n.data as Record<string, unknown>) : {}))
    .map((d) => (typeof d.markdown === "string" ? d.markdown : ""))
    .filter((t) => t.trim())
    .join("\n\n");
}

const lintTool = define(
  "brand_lint",
  {
    type: "object",
    properties: {
      text: { type: "string", description: "The text to check." },
      flow_seq: { type: "number", description: "Or an AI Flow doc's #number (this property's) to check its documents." },
    },
  },
  async (args, ctx) => {
    const s = services();
    let text = typeof args.text === "string" ? args.text : "";
    let source = "the text";
    const seqArg = str(args.flow_seq, args.flowSeq, args.seq).replace(/^#/, "");
    if (!text.trim() && seqArg) {
      if (!/^\d{1,9}$/.test(seqArg)) return hint("Pass the AI Flow doc's #number, e.g. 12.");
      const flow = await s.lintFlowBySeq(Number(seqArg)).catch(() => null);
      // A doc of another property reads as not found: this chat sees its own property's docs only.
      if (!flow || brainScopeOf(flow.property) !== scopeOf(ctx)) return hint(`No AI Flow doc #${seqArg} for this property.`, "/flow");
      text = flowText(flow.nodes);
      if (!text.trim()) return hint(`AI Flow #${seqArg} has no written document to check yet.`, `/flow/${seqArg}`);
      source = `AI Flow #${seqArg} “${clean(flow.name, 60)}”`;
    }
    if (!text.trim()) return hint("What should I check? Pass the text, or an AI Flow doc's flow_seq.");
    text = text.slice(0, LINT_MAX);

    // The page's rule (/api/brand/lint): the brand's own list when it has one, else the built-ins.
    const brain = ctx.siteUrl ? await s.getBrain(ctx.siteUrl).catch(() => null) : null;
    const brandList = !!brain && (brain.bannedWords.length > 0 || brain.customWords.length > 0);
    const words = brandList ? s.effectiveBannedWords(brain!) : s.roboticWords();
    const listName = brandList ? `${clean(brain!.name, 60)}'s blocked words` : "the built-in robotic-word list";
    const r: LintResult = s.lintText(text, words);
    const lines = r.matches.slice(0, 60).map((m) => `- “${clean(m.word, 60)}” ×${m.count} (${clean(m.category, 40)})`);
    return {
      raw: { total: r.total, wordCount: r.wordCount, density: r.density, list: brandList ? "brand" : "built-in" },
      summary: {
        headline: r.total
          ? `${plural(r.total, "robotic word or tell", "robotic words and tells")} in ${source} — ${r.density} per 1,000 words`
          : `No robotic words or tells in ${source} (${plural(r.wordCount, "word")})`,
        metrics: [
          { label: "Hits", value: int(r.total) },
          { label: "Words", value: int(r.wordCount) },
          { label: "Per 1,000", value: String(r.density) },
        ],
        ...(r.matches.length ? { table: { columns: ["Word", "Count", "Group"], rows: r.matches.slice(0, 8).map((m) => [clean(m.word, 60), m.count, clean(m.category, 40)]) } } : {}),
        note: fitLines([
          `Checked against ${listName}.`,
          ...(lines.length ? ["Hits (rewrite around them with plainer words):", ...lines] : []),
        ]),
        link: { href: PAGE, label: "Open Brand Voice" },
      },
    };
  },
);

/* ───────────────────────────── brand_voice_build ───────────────────────────── */

const buildTool = define(
  "brand_voice_build",
  {
    type: "object",
    properties: {
      domain: { type: "string", description: "Optional: the site, which must be this chat's property (the default)." },
    },
  },
  async (args, ctx) => {
    const property = propertyOf(ctx);
    if (typeof property !== "string") return property;
    const site = siteName(property);
    const asked = str(args.domain, args.site);
    if (asked && !isOwnProperty(asked, ctx)) {
      return hint(
        `Not built: AI chat builds the Brand Voice of this chat's property (${site}) only, not ${clean(asked, 80)}.`,
        PAGE,
        "To build another site's Brand Voice the user switches property in the header (or uses the Brand Voice page). Do not retry with another spelling.",
      );
    }
    const s = services();
    const scope = scopeOf(ctx);

    // One build per site at a time: a running one is joined, not started again.
    const running = s.findRunningBrandJob(property);
    if (running) {
      rememberJob(running.id, { kind: "brand", scope, label: site });
      status(ctx, `Already building the Brand Voice of ${site}`);
      return waitForJob("brand", running.id, ctx, MAX_WAIT_MS);
    }

    const b = await s.getBrain(property).catch(() => null);
    const rebuild = !!b?.voice;
    const keeps = "Your own blocked and allowed words, formats and switches stay.";
    const replaces = rebuild ? `It replaces the current voice rules, colours and fonts${b?.builtAt ? ` (built ${shortDate(b.builtAt)})` : ""}. ${keeps}` : "";
    if (await s.aiConfigured().catch(() => false)) {
      const no = await askToSpend(ctx, [
        {
          title: `${rebuild ? "Rebuild" : "Build"} the Brand Voice of ${site}`,
          detail: `Captures the live site's colours, fonts and copy (free), then your AI model writes the voice rules (one completion).${replaces ? ` ${replaces}` : ""}`,
          spend: "ai",
        },
      ]);
      if (no) return no;
    } else if (rebuild) {
      // No AI model: the page's plain fallback voice, which spends nothing — but it still replaces
      // the voice the user has, so they approve that.
      const answer = await askApproval(ctx, {
        title: `Rebuild the Brand Voice of ${site} without an AI model?`,
        detail: `No AI model is connected, so the voice is a plain one read from the site, not written rules. ${replaces}`,
        preview: { title: clean(b?.name ?? site, 60), markdown: b?.voice?.summary ? `Current voice: ${clean(b.voice.summary, 600)}` : "Current voice rules will be replaced." },
        approveLabel: "Rebuild",
        allowRevise: false,
      });
      if (isToolResult(answer)) return answer;
    }

    // Outside this call's Stop: Stop ends the wait below, never the build or its AI calls (kit startDetached).
    const jobId = startDetached(() => s.startBrandBuild(property));
    rememberJob(jobId, { kind: "brand", scope, label: site });
    status(ctx, `Building the Brand Voice of ${site}`);
    return waitForJob("brand", jobId, ctx, MAX_WAIT_MS);
  },
);

export const brandTools: ToolDefinition[] = [readTool, updateTool, formatsTool, lintTool, buildTool];
