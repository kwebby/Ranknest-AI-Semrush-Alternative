/**
 * Generate post ideas for one X Master profile — the work behind POST /api/x/ideas/generate,
 * and AI chat's x_ideas tool, which runs the very same generation in-process.
 *
 * Grounded in three things, in this order of authority:
 *   1. What is happening NOW — live posts from the profile's topic and account trackers. Only with
 *      an X data provider (./data-provider); without one, the ideas come from the other two.
 *   2. What the profile sounds like — retrieved from its own brain (own posts, inspiration
 *      accounts, uploaded sources), so ideas land in the user's register rather than the
 *      model's.
 *   3. What the corpus measured — the structural findings, passed as constraints rather than
 *      as content, because the corpus's vocabulary is a 2026 AI news cycle and does not
 *      transfer to other niches.
 *
 * Step 1 costs X data credits, and writing the ideas uses the user's AI model. The page
 * spends both on its Generate button; chat asks for each first, and a chat that was told no to the
 * X part passes `liveTrackers: false`, which reads no tracker at all.
 *
 * Server-only.
 */

import { complete, type AiProvider } from "@/lib/ai/provider";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { getProfile, listTrackers, addIdeas, touchTracker } from "@/lib/x/profiles";
import { listAccounts } from "@/lib/x/store";
import { needXData, xData, type XReading } from "@/lib/x/data-provider";
import { accountPosts, FREE_READING, readingOf, type AskX } from "@/lib/x/people";
import { withoutRemoved } from "@/lib/x/removed";
import { ABOUT_PEOPLE, MAX_LIVE_TRACKERS, POSTS_PER_TRACKER, roundUsd } from "@/lib/x/shapes";
import { X_MODEL } from "@/lib/x/score/model.data";
import { craftingPrompt } from "@/lib/x/score/craft";
import { DEFAULT_SETTINGS, rulesToPrompt } from "@/lib/x/types";
import type { XIdea, XTracker } from "@/lib/x/types";
import { recordXIdeaRun } from "@/lib/brain/x-activity";
import { orElse, PaidError, paidJob, takePaid, type Answer, type Got, type Pay } from "@/lib/x/paid";

export type IdeaKind = "post" | "thread" | "video";

export const IDEA_KINDS: readonly IdeaKind[] = ["post", "thread", "video"];

export { MAX_LIVE_TRACKERS, POSTS_PER_TRACKER };

type IdeaProblem = "profile_not_found" | "no_ai" | "bad_json";
const STATUS: Record<IdeaProblem, number> = { profile_not_found: 404, no_ai: 400, bad_json: 502 };

/** Why a generation produced nothing. Posts it had already paid to read are kept for the next try. */
export class IdeaGenerationError extends PaidError {
  declare readonly code: IdeaProblem;
  constructor(code: IdeaProblem, message: string) {
    super(STATUS[code], code, message);
    this.name = "IdeaGenerationError";
  }
}

export interface IdeaRun {
  ideas: XIdea[];
  generated: number;
  signalsUsed: number;
  /** What was really read from X, in US dollars. */
  usd: number;
  population: "sub25k" | "analysis";
  /** Trackers read for live posts (0 when none are on, or the caller said not to read them). */
  trackersRead: number;
}

const enabledTrackers = async (property: string): Promise<XTracker[]> => (await listTrackers(property)).filter((t) => t.enabled).slice(0, MAX_LIVE_TRACKERS);

/** The enabled trackers a generation would read live posts from, in the order it reads them. None while live X data is off. */
export async function liveTrackers(property: string): Promise<XTracker[]> {
  return (await xData()) ? enabledTrackers(property) : [];
}

/**
 * Only the findings that transfer. Every one is structural, and the wording keeps the
 * survivorship caveat attached so the model cannot restate a lift as a promise.
 */
function constraintBlock(population: "sub25k" | "analysis"): string {
  const rows = X_MODEL.populations[population]?.features ?? [];
  const lines = rows
    .slice()
    .sort((a, b) => Math.abs(b.reachLift) - Math.abs(a.reachLift))
    .slice(0, 8)
    .map((f) => {
      const dir = f.reachLift > 0 ? "helped" : "hurt";
      const saves =
        typeof f.savesLift === "number"
          ? `, but ${f.savesLift > 0 ? "helped" : "hurt"} bookmarks by ${Math.abs(f.savesLift).toFixed(0)}%`
          : "";
      return `- ${f.label}: ${dir} median likes by ${Math.abs(f.reachLift).toFixed(0)}%${saves} (n=${f.n}).`;
    });
  return lines.join("\n");
}

const likes = (n: number | null | undefined): string => (typeof n === "number" ? `(${n} likes)` : "");

/**
 * Models emit literal newlines and tabs INSIDE JSON string values often enough to matter, and
 * JSON.parse rejects those outright. Escaping them beats falling back to raw prose, which loses
 * the structure the caller asked for.
 */
function stripControls(raw: string): string {
    let out = "";
    let inString = false;
    let escaped = false;
    for (const ch of raw) {
      if (escaped) { out += ch; escaped = false; continue; }
      if (ch === "\\") { out += ch; escaped = true; continue; }
      if (ch === '"') { inString = !inString; out += ch; continue; }
      const code = ch.charCodeAt(0);
      if (inString && code < 0x20) {
        out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : "";
        continue;
      }
      out += ch;
    }
    return out;
}

export interface IdeasInput {
  kinds: IdeaKind[];
  count: number;
  model: { provider: AiProvider; model: string } | null;
  /** Read live posts from the enabled trackers (default true, as the page does). */
  liveTrackers: boolean;
  /** The provider's prices and limits when it started, so it can be finished without the provider. */
  reading?: XReading;
}

/**
 * One run of ideas, as a paid job (lib/x/paid). The page and AI chat share it, so the same run asked for by
 * both is only paid for once.
 */
export async function ideasJob(
  property: string, o: Partial<IdeasInput>, page: { place?: string | null; signal?: AbortSignal; price?: string; approval?: string | null } = {},
): Promise<Got> {
  const kinds = IDEA_KINDS.filter((k) => !o.kinds?.length || o.kinds.includes(k));
  const input: IdeasInput = {
    kinds: kinds.length ? kinds : [...IDEA_KINDS], count: Math.min(Math.max(o.count ?? 6, 1), 12), model: o.model ?? null, liveTrackers: o.liveTrackers !== false,
  };
  const label = `Ideas for ${input.kinds.map((k) => `${k}s`).join(", ")}`;
  const x = input.liveTrackers ? await xData() : null;
  const finish: IdeasInput = { ...input, ...(x ? { reading: readingOf(x) } : {}) };
  return paidJob({ kind: "ideas", property, input, finish, label, ...page, work: (pay) => ideasWork(property, finish, pay) });
}

/**
 * Generate, save (deduped on the title) and record one run of ideas, or join the same run if it's already
 * going. Throws IdeaGenerationError for a missing profile, no AI source or unusable model output; a plan
 * error (lib/ai/plans) propagates as it is, for the caller to word. `shared` says nothing new was paid for.
 */
export async function generateIdeas(input: { property: string } & Partial<IdeasInput>): Promise<IdeaRun & { shared: boolean }> {
  const { property, ...o } = input;
  const got = await ideasJob(property, o);
  if (!got.ok) throw got.error;
  if (got.how === "refused") throw new Error(String(got.answer.body.message));
  if (got.answer.status >= 400) throw new IdeaGenerationError("profile_not_found", "profile not found");
  // The ideas are saved, and the caller has the rest.
  if (got.id && got.how !== "joined") await takePaid(property, got.id);
  return { ...(got.answer.body as unknown as IdeaRun), shared: got.how !== "new" };
}

/** The work of one run. Its ideas are saved at the end, and saving them again changes nothing. */
export async function ideasWork(property: string, input: IdeasInput, pay: Pay): Promise<Answer> {
  const profile = await getProfile(property);
  if (!profile) throw new IdeaGenerationError("profile_not_found", "profile not found");

  const { kinds, count } = input;
  const niche = [profile.niche, profile.audience].filter(Boolean).join(" — ") || "this account's niche";

  /* ---------------------------------------------------- 1. what is happening now */
  const active = input.liveTrackers ? await enabledTrackers(property) : [];
  const signals: string[] = [];
  /** The posts the ideas were written from, so they can be found again if one is removed. */
  const used: XIdea["evidence"] = [];
  const read: XTracker[] = [];
  let spent = 0;

  const reading = input.reading ?? FREE_READING;
  for (const t of active) {
    // Each answer is kept as it's paid for, under its tracker.
    const ask: AskX = (step, run) => pay.buy(`tracker ${t.id} ${step}`, async () => run(await needXData()));
    try {
      let found: { text: string; likes: number | null | undefined; url: string | undefined; by: string }[];
      if (t.kind === "topic") {
        const res = await ask("search", (x) => x.search({ query: `${t.target} -filter:replies`, type: "Top", limit: POSTS_PER_TRACKER }));
        spent += res.usd;
        found = (await withoutRemoved(res.items)).slice(0, POSTS_PER_TRACKER).map((i) => ({ text: i.snippet ?? i.title, likes: i.stats?.likes, url: i.url, by: i.subtitle ?? "X" }));
      } else {
        const got = await accountPosts(reading, { handle: t.target, limit: POSTS_PER_TRACKER }, ask);
        spent += got.usd;
        found = (await withoutRemoved(got.posts)).filter((p) => !p.isRetweet).map((p) => ({ text: p.text, likes: p.likeCount, url: p.url, by: `@${p.handle}` }));
      }
      if (found.length) {
        signals.push(
          `${t.kind === "topic" ? `Topic "${t.target}" right now` : `@${t.target} recently`}:\n` +
            found.map((p) => `  · ${p.text.replace(/\s+/g, " ").slice(0, 160)} ${likes(p.likes)}`).join("\n"),
        );
        for (const p of found) if (p.url) used.push({ label: p.by, url: p.url });
      }
      read.push(t);
      await touchTracker(t.id, { at: new Date().toISOString() });
    } catch (err) {
      // A dead tracker (or live X data turned off) must not stop idea generation: the rest still stands.
      orElse(null)(err);
    }
  }

  /* ------------------------------------------------- 2. what this account sounds like */
  const voiceQuery = [profile.niche, profile.audience, profile.goals].filter(Boolean).join(" ") || profile.handle;
  const hits = await pay.buy("voice", () => searchKnowledgeBase(property, voiceQuery, { k: 8 })).catch(orElse([]));
  const voiceBlock = hits.length
    ? hits.map((h) => `  · ${h.content.replace(/\s+/g, " ").slice(0, 220)}`).join("\n")
    : "(nothing indexed yet — write in a plain, concrete register)";

  /* ------------------------------------------------------------- 3. what was measured */
  // The fitted effects differ sharply above and below 25K followers, so the constraints handed
  // to the model must come from the stratum this account actually sits in.
  const owner = (await listAccounts(property)).find((a) => a.role === "owner");
  const population = (owner?.followers ?? 0) >= 25_000 ? "analysis" : "sub25k";
  const constraints = constraintBlock(population);

  const system = [
    "You generate post ideas for one specific X account.",
    `You are given ${signals.length ? "what is happening in their niche right now, " : ""}samples of how they actually write, and structural findings from a study of 21,864 high-performing posts.`,
    "",
    "Rules:",
    "- Ideas must be specific to the niche and usable today. No generic advice.",
    "- Match the account's register from the samples. Do not invent a new voice.",
    "- The findings describe posts that ALREADY performed. They are constraints on shape, never guarantees. Never promise reach.",
    "- Do not mention the study, the findings, or that you are an AI.",
    `- ${ABOUT_PEOPLE}`,
    // The profile's own writing rules, so an idea's draft obeys the same house style the
    // composer does — otherwise "use this idea" produces something the user has to re-edit.
    rulesToPrompt({ ...DEFAULT_SETTINGS.rules, ...(profile.settings?.rules ?? {}) }),
    "",
    "Return STRICT JSON only, no prose, no code fence:",
    '{"ideas":[{"kind":"post|thread|video","title":"short label","angle":"why this lands, one line","body":"the actual draft — for a thread, separate posts with a blank line"}]}',
  ].join("\n");

  const user = [
    `ACCOUNT: @${profile.handle}`,
    `NICHE: ${niche}`,
    profile.goals ? `GOALS: ${profile.goals}` : "",
    "",
    signals.length ? `WHAT IS HAPPENING NOW:\n${signals.join("\n\n")}` : "",
    "",
    `HOW THIS ACCOUNT WRITES:\n${voiceBlock}`,
    "",
    `MEASURED STRUCTURAL FINDINGS (shape constraints, not promises):\n${constraints}`,
    "",
    craftingPrompt(population, "reach"),
    "",
    `Generate ${count} ideas spread across these kinds: ${kinds.join(", ")}.`,
  ]
    .filter(Boolean)
    .join("\n");

  // An answer that can't be used isn't kept, so trying again asks for a new one.
  const parsed = await pay.buy("ideas", async () => {
    const raw = await complete(
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      { maxTokens: 2400, temperature: 0.8, override: input.model },
    );
    if (!raw) throw new IdeaGenerationError("no_ai", "No AI provider configured. Add an OpenAI or OpenRouter key in Settings.");
    return parseIdeas(raw);
  });

  const incoming = (parsed.ideas ?? [])
    .filter((i) => i.title?.trim() && i.body?.trim())
    .map((i) => ({
      source: "trend" as XIdea["source"],
      title: i.title!.trim().slice(0, 200),
      angle: i.angle?.trim().slice(0, 400) ?? null,
      body: i.body!.trim(),
      // `shape` doubles as the composer's kind, so it is normalised here rather than trusted.
      shape: (["post", "thread", "video"].includes(i.kind ?? "") ? i.kind! : "post"),
      evidence: signals.length ? [{ label: `${read.length} tracker${read.length === 1 ? "" : "s"}` }, ...used] : [],
      relevance: null,
      templateId: null,
    }));

  const saved = await addIdeas(property, incoming);
  if (saved.length !== incoming.length) throw new Error("the ideas couldn't all be saved");
  recordXIdeaRun({ property, ideas: saved, kinds, trackers: read, signals: signals.length });

  const run: IdeaRun = {
    ideas: saved,
    generated: incoming.length,
    signalsUsed: signals.length,
    usd: roundUsd(spent),
    population,
    trackersRead: read.length,
  };
  return { status: 200, body: { ...run } };
}

type Parsed = { ideas?: { kind?: string; title?: string; angle?: string; body?: string }[] };

/** Models still fence JSON sometimes despite the instruction; recover rather than fail. */
function parseIdeas(raw: string): Parsed {
  const jsonText = raw.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "").trim();
  const repaired = stripControls(jsonText);
  for (const text of [repaired, repaired.match(/\{[\s\S]*\}/)?.[0]]) {
    try {
      const parsed = text ? (JSON.parse(text) as Parsed | null) : null;
      if (parsed && Array.isArray(parsed.ideas)) return parsed;
    } catch {
      /* the next way */
    }
  }
  throw new IdeaGenerationError("bad_json", "The model did not return usable JSON.");
}
