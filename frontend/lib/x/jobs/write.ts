/**
 * Writing a post, thread or video script from a source (POST /api/x/compose). It's a paid job
 * (lib/x/paid), and its words are kept until the composer has them.
 *
 * Server-only.
 */

import { complete, type AiProvider } from "@/lib/ai/provider";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { fetchPage } from "@/lib/kb/fetch";
import { getProfile } from "@/lib/x/profiles";
import { listAccounts } from "@/lib/x/store";
import { X_MODEL } from "@/lib/x/score/model.data";
import { craftingPrompt } from "@/lib/x/score/craft";
import { markSourcesUsed } from "@/lib/kb/store";
import { webSearch } from "@/lib/ai/web-search";
import { DEFAULT_SETTINGS, rulesToPrompt, fillTags } from "@/lib/x/types";
import { recordDraft } from "@/lib/brain/ingest";
import { orElse, PaidError, type Answer, type Pay } from "@/lib/x/paid";
import { ABOUT_PEOPLE } from "@/lib/x/shapes";

type Mode = "post" | "thread" | "video";
type Source = "url" | "youtube" | "document" | "brain" | "idea" | "template";

/**
 * The per-mode brief.
 *
 * Layout is deliberately NOT specified here: the user's writing rules own that, and stating a
 * shape in both places produced a direct contradiction (this block used to demand a single
 * unbroken line while the rules asked for paragraph breaks, leaving the model to pick one).
 * Whatever is measured about shape reaches the model through `constraints()` as evidence, and
 * through `rules` as instruction. This block only says what KIND of thing to write.
 */
const MODE_BRIEF: Record<Mode, string> = {
  post: "Write ONE X post, under 280 characters.",
  thread:
    "Write an X thread. The first post must stand alone and earn the tap; every following post must " +
    "carry one idea and read on its own. Keep each post under 280 characters.",
  video: "Write a short-form video for X.",
};

/**
 * Two kinds of video, because they are shot completely differently.
 *
 * A talking script is a person to camera: the words carry it, and the screen mostly shows the
 * speaker. A showcase has no speaker at all — a build, a cook, a design walkthrough, a
 * side-by-side — where the footage carries it and text on screen does the talking. Writing one
 * brief for both produces a script that fits neither.
 */
type VideoMode = "script" | "showcase";

const VIDEO_BRIEF: Record<VideoMode, string> = {
  script:
    "This is a TALKING video: one person to camera. Write what they say, out loud, in their own " +
    "voice. Short sentences a person can actually deliver without a teleprompter. The hook is the " +
    "first thing said, in the first two seconds, before any introduction. `showcase` should say " +
    "what is on screen behind or beside the speaker.",
  showcase:
    "This is a SHOWCASE video: NO ONE SPEAKS. The footage carries it and on-screen text does the " +
    "talking. Think a build sequence, a cook, a design walkthrough, a before-and-after, a " +
    "side-by-side comparison. Write `script` as the on-screen text beat by beat, each line short " +
    "enough to read in two seconds. Write `showcase` as the shot list: what is filmed at each beat, " +
    "in order, shootable on a phone with no crew.",
};

function constraints(population: "sub25k" | "analysis"): string {
  return (X_MODEL.populations[population]?.features ?? [])
    .slice()
    .sort((a, b) => Math.abs(b.reachLift) - Math.abs(a.reachLift))
    .slice(0, 7)
    .map((f) => `- ${f.label}: median likes ${f.reachLift > 0 ? "+" : ""}${f.reachLift.toFixed(0)}% (n=${f.n})`)
    .join("\n");
}

/** YouTube gives a usable transcript-ish page through the normal crawler for most videos. */
function normaliseYouTube(raw: string): string {
  const id = raw.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/)?.[1];
  return id ? `https://www.youtube.com/watch?v=${id}` : raw;
}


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

export interface WriteInput {
  mode: Mode;
  source: Source;
  url?: string;
  text?: string;
  seed?: string;
  /** Only for a thread. */
  parts?: number;
  /** Only for a video. */
  videoMode?: VideoMode;
  /** Which metric to optimise for. The two lanes genuinely disagree. */
  lane: "reach" | "saves";
  /** Allow material already used by a draft. Off by default so repeats do not happen. */
  reuse: boolean;
  /** Per-generation override of the profile's web-search setting. */
  webSearch?: boolean;
  model?: { provider: AiProvider; model: string } | null;
}

/** What makes one request to write different from another: only what it really uses. */
export function writeInput(b: Record<string, unknown>): WriteInput {
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const mode: Mode = b.mode === "thread" || b.mode === "video" ? b.mode : "post";
  const source: Source = (["url", "youtube", "document", "idea", "template"] as const).find((x) => x === b.source) ?? "brain";
  const parts = Number(b.parts ?? 5);
  return {
    mode, source, url: text(b.url), text: text(b.text), seed: text(b.seed),
    ...(mode === "thread" ? { parts: Math.min(Math.max(Number.isFinite(parts) ? parts : 5, 2), 15) } : {}),
    ...(mode === "video" ? { videoMode: b.videoMode === "showcase" ? "showcase" as const : "script" as const } : {}),
    lane: b.lane === "saves" ? "saves" : "reach",
    reuse: b.reuse === true,
    ...(typeof b.webSearch === "boolean" ? { webSearch: b.webSearch } : {}),
    model: (b.model as WriteInput["model"]) ?? null,
  };
}

const answer = (body: Record<string, unknown>, status = 200): Answer => ({ status, body });

export async function writeWork(property: string, body: WriteInput, pay: Pay): Promise<Answer> {
  const profile = await getProfile(property);
  if (!profile) return answer({ error: "profile not found", message: "This profile isn't here any more." }, 404);

  const { mode, source } = body;
  const parts = body.parts ?? 5;

  /* ------------------------------------------------------------- raw material */
  let material = "";
  let materialLabel = "";
  /** kb_page urls this draft was written from, marked used on success so they do not repeat. */
  let usedUrls: string[] = [];
  let brainHits: Awaited<ReturnType<typeof searchKnowledgeBase>> = [];

  if (source === "url" || source === "youtube") {
    const raw = (body.url ?? "").trim();
    if (!raw) return answer({ error: "url required" }, 400);
    const url = source === "youtube" ? normaliseYouTube(raw) : raw;
    const page = await fetchPage(url).catch(() => null);
    // A page that says it isn't there has words too, but they aren't the ones that were asked for.
    if (page && page.statusCode >= 400) {
      return answer({ error: "unreadable", message: `${url} answered with an error (${page.statusCode}), so nothing was written. Check the address, or paste the text instead.` }, 422);
    }
    if (!page?.markdown?.trim()) {
      return answer({ error: "unreadable", message: `Nothing readable at ${url}. Paste the text instead.` }, 422);
    }
    material = page.markdown.slice(0, 9000);
    materialLabel = page.title || url;
  } else if (source === "document" || source === "idea" || source === "template") {
    material = (body.text ?? "").trim().slice(0, 9000);
    if (!material) return answer({ error: "text required" }, 400);
    materialLabel = source === "template" ? "template skeleton" : source;
  } else {
    // "brain": no external input — pull the account's own strongest material to riff on.
    //
    // Excludes anything already consumed by a draft, and anything the tool itself generated:
    // without both, every run returned the same top-k chunks and therefore the same post.
    // Searching costs an embedding.
    const hits = await pay
      .buy("material", () =>
        searchKnowledgeBase(
          property,
          body.seed || [profile.niche, profile.audience].filter(Boolean).join(" ") || profile.handle,
          { k: 8, excludeUsed: !body.reuse, excludeKinds: ["generated"] },
        ),
      )
      .catch(orElse([]));
    brainHits = hits;
    material = hits.map((h) => h.content.slice(0, 400)).join("\n---\n").slice(0, 9000);
    materialLabel = "your indexed material";
    usedUrls = [...new Set(hits.map((h) => h.url))];
    if (!material) {
      return answer(
        {
          error: "exhausted",
          message: body.reuse
            ? "Nothing indexed yet. Add sources on the Index page first."
            : "Every source has already been used for a draft. Add more on the Index page, or turn on reuse to write from them again.",
        },
        422,
      );
    }
  }


  const settings = { ...DEFAULT_SETTINGS, ...(profile.settings ?? {}) };
  const rules = { ...DEFAULT_SETTINGS.rules, ...(settings.rules ?? {}) };
  const indexing = { ...DEFAULT_SETTINGS.indexing, ...(settings.indexing ?? {}) };

  /* ------------------------------------------------------------------- voice */
  const voiceHits = await pay.buy("voice", () => searchKnowledgeBase(property, body.seed || profile.handle, { k: 6 })).catch(orElse([]));
  const voice = voiceHits.length
    ? voiceHits.map((h) => `  · ${h.content.replace(/\s+/g, " ").slice(0, 200)}`).join("\n")
    : "(nothing indexed — write plainly and concretely)";

  /** The voice, and "from your brain", can draw on posts that were read from X. */
  const xPosts = [...voiceHits, ...brainHits].some((h) => h.url.startsWith("x:tweet/"));

  const owner = (await listAccounts(property)).find((a) => a.role === "owner");
  const population = (owner?.followers ?? 0) >= 25_000 ? "analysis" : "sub25k";

  /* --------------------------------------------------- fresh context from the web */
  // A post about "what is happening" is only as good as how recent its facts are, and the
  // brain is by definition historical. One search, only when the user has opted in.
  let fresh = "";
  // The request wins over the profile default when it says anything at all.
  const wantsSearch = typeof body.webSearch === "boolean" ? body.webSearch : indexing.webSearch;
  if (wantsSearch) {
    const query = [body.seed, profile.niche, indexing.topics.slice(0, 2).join(" ")]
      .filter(Boolean)
      .join(" ")
      .slice(0, 120);
    if (query) {
      try {
        // Free results only. The composer's "Search the web first" is on by default and says it
        // "costs one search", never that it can spend DataForSEO credits — so web search's paid
        // Google fallback is never made from here unasked.
        const res = await webSearch(query, { num: 4, read: 1, confirmPaid: async () => false });
        fresh = res.results
          .map((r, i) => `[${i + 1}] ${r.title} — ${r.url}\n${r.snippet}`)
          .join("\n")
          .slice(0, 3000);
      } catch {
        // Search is enrichment; losing it must not lose the draft.
      }
    }
  }

  const ruleBlock = rulesToPrompt(rules);
  const system = [
    fillTags(settings.systemPrompt || DEFAULT_SETTINGS.systemPrompt, {
      handle: `@${profile.handle}`,
      niche: [profile.niche, profile.audience].filter(Boolean).join(" — ") || "unspecified",
      voice,
      rules: ruleBlock,
      style: settings.styleDirection ?? "",
    }),
    "",
    MODE_BRIEF[mode],
    mode === "video" ? VIDEO_BRIEF[body.videoMode === "showcase" ? "showcase" : "script"] : "",
    "",
    // The measured factors as INSTRUCTIONS rather than statistics. A model handed "-22.3%" has
    // to infer what to do about it; a model handed "make the opening line longer than ten
    // words" does not.
    craftingPrompt(population, body.lane ?? "reach"),
    "",
    "Additional rules:",
    "- Match the account's register from the samples. Do not invent a new voice.",
    "- The findings describe posts that ALREADY performed. They constrain shape; they never promise reach.",
    "- Do not mention the study, the source material, or that you are an AI.",
    xPosts ? `- ${ABOUT_PEOPLE}` : "",
    "",
    "Return STRICT JSON only, no prose, no code fence:",
    mode === "thread"
      ? '{"title":"short label","parts":["post 1","post 2","..."]}'
      : mode === "video"
        ? '{"title":"short label","hook":"first two seconds","script":"the full script with beats","showcase":"what to show on screen"}'
        : '{"title":"short label","text":"the post"}',
  ].join("\n");

  const user = [
    `ACCOUNT: @${profile.handle}`,
    profile.niche ? `NICHE: ${profile.niche}` : "",
    profile.audience ? `AUDIENCE: ${profile.audience}` : "",
    "",
    `SOURCE MATERIAL (${materialLabel}):\n${material}`,
    "",
    fresh ? `FRESH CONTEXT FROM THE WEB (today):\n${fresh}\n` : "",
    indexing.topics.length ? `TOPICS THIS ACCOUNT COVERS: ${indexing.topics.join(", ")}` : "",
    indexing.nicheNotes ? `MORE ON THE NICHE: ${indexing.nicheNotes}` : "",
    body.url ? `LINK TO INCLUDE IN THE CALL TO ACTION: ${body.url}` : "",
    "",
    `MEASURED SHAPE CONSTRAINTS:\n${constraints(population)}`,
    "",
    mode === "thread" ? `Write ${parts} posts.` : "",
    body.seed ? `The user asked for: ${body.seed.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const raw = await pay.buy("write", async () => {
    const out = await complete(
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      { maxTokens: 2400, temperature: 0.75, override: body.model ?? null },
    );
    if (!out) throw new PaidError(400, "no_ai", "No AI provider configured. Add an OpenAI or OpenRouter key in Settings.");
    return out;
  });

  const cleaned = raw.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "").trim();
  const repaired = stripControls(cleaned);
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(repaired);
  } catch {
    const m = repaired.match(/\{[\s\S]*\}/);
    if (!m) {
      // Rather than fail, hand back the prose — a usable draft beats an error toast.
      return answer({ mode, title: "Draft", text: cleaned.slice(0, 4000), parts: [cleaned.slice(0, 4000)] });
    }
    try {
      parsed = JSON.parse(m[0]);
    } catch {
      return answer({ mode, title: "Draft", text: cleaned.slice(0, 4000), parts: [cleaned.slice(0, 4000)] });
    }
  }

  // Only after a usable draft came back: marking on failure would burn the material for nothing.
  if (usedUrls.length) await markSourcesUsed(property, usedUrls).catch(() => 0);

  // Remember the draft in the Brain — fire-and-forget, never part of the response.
  // The model can return valid JSON that is not an object (`null`, a bare string); reading
  // fields off that must not turn a usable response into a 500.
  try {
    const draft = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
    const draftText =
      typeof draft.text === "string"
        ? draft.text
        : Array.isArray(draft.parts)
          ? draft.parts.filter((p): p is string => typeof p === "string").join("\n\n")
          : [draft.hook, draft.script].filter((p): p is string => typeof p === "string").join("\n\n");
    recordDraft({
      property,
      text: draftText,
      title: typeof draft.title === "string" ? draft.title : null,
      mode,
      sourceUrl: source === "url" || source === "youtube" ? (body.url ?? null) : null,
      seed: body.seed || null,
    });
  } catch {
    // Remembering the draft is best-effort.
  }

  return answer({
    mode,
    videoMode: body.videoMode ?? "script",
    source,
    materialLabel,
    population,
    lane: body.lane ?? "reach",
    sourcesUsed: usedUrls.length,
    webSearched: wantsSearch && !!fresh,
    ...parsed,
  });
}
