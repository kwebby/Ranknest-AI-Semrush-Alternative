/**
 * AI chat runs — the contract shared by the server runtime, the tools and every chat surface.
 *
 * The chat's tool loop runs outside the HTTP request, in a server-side RUN: started by
 * POST /api/ai/runs, it keeps going when the user changes page, reloads, or closes the Dock, and
 * it saves the conversation itself. Any surface (the AI chat page, the Dock, the dashboard prompt
 * box) can attach to a run by id and replay its events from any point, so they all show the same
 * thing. Only quitting the app ends a run; the next launch marks it `interrupted`.
 *
 * What the user sees is built from these events, in three layers:
 *   1. while it works: the mascot thinking and ONE live line (the latest `status`, else the running
 *      step's label) with the elapsed time — no tool cards, tables or charts;
 *   2. when done: "What I looked at (N)" — the `step` lines, collapsed;
 *   3. the answer (the final round's `content`), then a card per `artifact` (deliverable file).
 * A run that needs to spend credits stops at a `confirm` event and waits for the user — every
 * time, for every kind of spend: nothing in the app turns that off. A tool that needs the user
 * to choose first (a carousel's template, colours, brand) stops at a `choice` event the same way.
 *
 * This file is client-safe: types and pure helpers only. Its one runtime import, isAppPath, is a
 * pure function with no imports of its own.
 */

import type { ChatMemoryItem, ChatReference, ChatUsage } from "@/lib/ai/chat";
import type { ToolSummary } from "@/lib/ai/tools/types";
import type { ChatAttachment } from "@/lib/ai/attachments/types";
import type { PageContext } from "@/lib/ai/attachments/pageContext";
import { isAppPath } from "@/lib/http/appPath";

/* ───────────────────────────── runs ───────────────────────────── */

/**
 * running      the loop is working (model call or tool)
 * waiting      paused on a `confirm` the user has not answered, or on a long job (audit, crawl)
 * done         finished with an answer
 * error        stopped on a failure it reported
 * cancelled    the user pressed Stop
 * interrupted  the app quit while it ran (set on the next launch); it can be started again
 */
export type RunStatus = "running" | "waiting" | "done" | "error" | "cancelled" | "interrupted";

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ["done", "error", "cancelled", "interrupted"];
export const isTerminalRun = (s: RunStatus): boolean => TERMINAL_RUN_STATUSES.includes(s);

/** Where a run was started from. Surfaces render the same events; this only labels the run. */
export type RunSurface = "chat" | "dock" | "dashboard" | "xmaster";

/** POST /api/ai/runs — start a turn. The server pins scope/property; never trust these for access. */
export interface StartRunBody {
  /** Omit to start a new conversation; the response carries its id. */
  conversationId?: string;
  /** The user's new message. Earlier turns are read from the saved conversation, not resent. */
  message: {
    content: string;
    references?: ChatReference[];
    /**
     * Files uploaded to THIS conversation first (POST /api/ai/uploads). Only `id` is read: the
     * run looks each one up in the conversation's own upload folder (another chat's id is refused,
     * 400 bad_attachment) and takes the name, type and size from there. At most 5. With files,
     * `content` may be empty.
     */
    attachments?: ChatAttachment[];
    /** "Include this page" — what the page the user is on exposes (lib/ai/attachments/pageContext.ts), as data. */
    pageContext?: PageContext | null;
  };
  /** A model choice from the picker; omitted = the Settings default. */
  model?: { provider: string; model: string } | null;
  surface: RunSurface;
  /** "agent" (default): tools on; "plain": no tools; or an explicit @-mentioned tool list. */
  tools?: "agent" | "plain" | string[];
  /** Search Console property id for a NEW conversation; an existing one keeps its pinned property. */
  property?: string | null;
  /** X Master: the profile namespace (`x:@handle`) instead of a Search Console site. */
  kbProperty?: string | null;
  useMemory?: boolean;
  webSearch?: boolean;
  /*
   * What the chat sent before runs existed and still means (additive; every one is optional and
   * the server has a default for it):
   */
  /** The property's display name for the prompt; omitted = looked up from Search Console. */
  propertyLabel?: string | null;
  /** The user's own system prompt (Chat settings); blank or omitted = the default prompt. */
  systemPrompt?: string;
  /** Pull the property's own pages from the knowledge base into the prompt. Default off. */
  useKb?: boolean;
  /** Ask OpenRouter for visible reasoning (not shown by run surfaces; kept for parity). */
  reasoning?: boolean;
  /**
   * "Continue where it stopped" — this turn picks up the conversation's latest reply, which
   * the app closing (or a restart) left `interrupted`. The server reads that saved turn itself (what
   * was done, what it made, what its approved plan still had left) and tells the model, so it
   * finishes without redoing paid steps; every spend still asks again. Refused (409 not_resumable)
   * when `runId` is not the latest reply of this conversation or did not end `interrupted`.
   */
  resume?: { runId: string };
}

/** What the user's message says when they press "Continue where it stopped" (StartRunBody.resume). */
export const RESUME_MESSAGE = "Continue where it stopped.";

export interface StartRunResponse {
  runId: string;
  conversationId: string;
}

/** GET /api/ai/runs?active=1[&conversationId=] — what a reloaded window reattaches to. */
export interface RunSummary {
  runId: string;
  conversationId: string;
  surface: RunSurface;
  status: RunStatus;
  startedAt: string;
  updatedAt: string;
  /** Highest event seq so far; attach with ?after=<seq you already have>. */
  lastSeq: number;
  /** The live line, for a compact "Working…" indicator without attaching. */
  statusText?: string;
  /**
   * A confirm or a choice card is waiting on the user (`waiting` alone also covers a long job).
   * A window that stopped following the run reads this to put the question back on screen.
   */
  needsAnswer?: boolean;
}

/**
 * POST /api/ai/runs/[runId]/confirm — the user's answer to a `confirm` event. One answer covers
 * that one card: there is no "don't ask again", so the next spend asks again (a field anything
 * older still sends, such as `remember`, is ignored).
 */
export interface ConfirmBody {
  confirmId: string;
  approve: boolean;
}

/**
 * POST /api/ai/runs/[runId]/choice — the user's answer to a `choice` event. One value per
 * field key: an option id of that field, or — for a palette field with `allowCustom` — the custom
 * colours as "custom:#rrggbb,#rrggbb" (1–5). The server checks every value against what was offered
 * (choiceValueValid) before the tool sees it; anything else is a 400. A key the answer leaves out
 * keeps its field's default.
 */
export interface ChoiceBody {
  choiceId: string;
  values: Record<string, string>;
  /**
   * The user closed the card without choosing (Cancel): the choice resolves to null, as a timeout
   * does, and the tool does not go on. `values` is ignored (send {}).
   */
  cancel?: boolean;
}

/* ───────────────────────────── events ───────────────────────────── */

/**
 * GET /api/ai/runs/[runId]/events?after=<seq> streams these as server-sent events:
 *   `id: <seq>\ndata: <JSON RunEvent>\n\n`, with `: ping` every 15 s.
 * The stream replays everything after `after` (0 = from the start), then follows live, and ends
 * after the terminal `run` event. Every event carries a strictly increasing `seq` per run.
 */
export type RunEvent = RunEventBody & { seq: number; at: string };

export type RunEventBody =
  /** Lifecycle. The first event is always { status: "running" }; the last is a terminal status. */
  | { type: "run"; status: RunStatus; conversationId: string; model?: string }
  /** What the Brain recalled for this turn (shown as one transcript line). */
  | { type: "memory"; items: ChatMemoryItem[] }
  /**
   * One transcript line: a tool call, a memory recall, a wait on a job, or a plan step. Emitted
   * when it starts (status "running") and again with the same id when it ends.
   */
  | { type: "step"; step: RunStep }
  /** The live line for long work: "Crawling 120 of 500 pages", "Writing the PDF". */
  | { type: "status"; text: string; done?: number; total?: number }
  /**
   * Assistant text. `round` counts model calls in this turn (0-based). Text from rounds that
   * also called tools is the model narrating ("I'll check Search Console"): surfaces put it in
   * the transcript. The final round's text is the answer.
   */
  | { type: "content"; round: number; delta: string }
  /** A deliverable the run produced (also registered in the Library when it is a file). */
  | { type: "artifact"; artifact: RunArtifact }
  /** The run wants to spend; it is `waiting` until POST …/confirm answers. */
  | { type: "confirm"; confirm: RunConfirm }
  /** The user answered a confirm (or it timed out): resumes or skips that action. */
  | { type: "confirmed"; confirmId: string; approved: boolean }
  /**
   * The run wants the user to choose before it goes on (a carousel's template, colours and brand;
   * a thumbnail's): `waiting` until POST …/choice answers. Asked BEFORE any spend confirm, so the
   * user sets up what they want first and is then asked what it costs.
   */
  | { type: "choice"; choice: RunChoice }
  /** The user chose (`values`), or nobody did (null: timeout, Stop, the app closed) — the tool then does not go on. */
  | { type: "chosen"; choiceId: string; values: Record<string, string> | null }
  /**
   * The user approved a multi-step plan (plan_steps' card). Surfaces show it as a
   * checklist that ticks as matching steps finish (planProgress); the saved turn keeps it.
   */
  | { type: "plan"; plan: RunPlan }
  /** A failure the run is reporting (a terminal `run` event with status "error" follows). */
  | { type: "error"; code: string; message: string }
  | { type: "usage"; usage: ChatUsage };

export type RunStepKind = "tool" | "memory" | "wait" | "plan";

export interface RunStep {
  id: string;
  kind: RunStepKind;
  /** Plain past-tense-ready label: "Search Console: top movers", "Waited for the audit". */
  label: string;
  /** One line of what it found — the tool's headline, e.g. "8 sources", "Site Health 82". */
  detail?: string;
  status: "running" | "done" | "error" | "skipped";
  /** Tool name for tool steps (catalog name), for icons and debugging. */
  tool?: string;
  startedAt: string;
  endedAt?: string;
}

export type ArtifactKind = "pdf" | "csv" | "zip" | "doc" | "flow" | "carousel" | "audit" | "image" | "llms" | "link";

export interface RunArtifact {
  id: string;
  kind: ArtifactKind;
  title: string;
  /**
   * Where it opens. In-app paths ("/flow/12", "/seo/audit/<id>", "/library/item/<id>") are
   * navigated in place by the surface; files use the Library file URL.
   */
  href: string;
  /** Library item id + #seq when the artifact is a registered file. */
  libraryId?: string;
  librarySeq?: number;
  /** Small, card-sized preview: CSV first rows, a cover/thumbnail URL, an excerpt, page count. */
  preview?: {
    headers?: string[];
    rows?: (string | number)[][];
    rowCount?: number;
    imageUrl?: string;
    excerpt?: string;
    pages?: number;
  };
  /**
   * A carousel's LinkedIn PDF that could not be printed where it was made (no browser to
   * print with). The card offers "Open print view", which asks POST /api/carousels/<id>/pdf for a
   * fresh print link each time, as the carousel editor does: a link written into the answer works
   * once, for ten minutes.
   */
  printCarouselId?: string;
  /**
   * flow_export: an AI Flow document's PDF that could not be printed where it was made. The
   * card's print view asks POST /api/flow/pdf for a fresh one-time link each time, as for a carousel.
   */
  printFlow?: { flowId: string; nodeId: string };
  /**
   * What a planner tool changed (lib/ai/tools/planner.ts) — the planner pages it touched, and
   * the ids it added there — so a planner board open in this window follows it live
   * (components/planner/live.ts, from ChatRunProvider) instead of saving a stale copy over it.
   */
  planner?: { pages: string[]; added?: string[] };
  /**
   * An AI Flow document a flow tool changed (lib/ai/tools/flowedit.ts) and the nodes it
   * changed or added, so an open canvas or planner document overlay saves its own edits and reads
   * the document again (components/flow/live.ts) instead of saving its older copy over it.
   */
  flow?: { flowId: string; nodeIds?: string[] };
  /**
   * A carousel a creative tool changed (lib/ai/tools/creative.ts: carousel_edit, each slide
   * carousel_repaint paints) and the ids of the slides it changed, so an open carousel editor
   * merges it in (components/carousels/live.ts).
   */
  carousel?: { id: string; slides?: string[] };
}

/**
 * What a spend costs, in plain words the confirm card can show. `x` = the credits of the X
 * data provider (lib/x/data-provider). `embeddings` = the user's OpenAI/OpenRouter key embedding pages in bulk: a
 * knowledge-base sync from chat. Ordinary retrieval (search_knowledge_base, Brain recall) embeds one
 * query and never asks.
 */
export type SpendKind = "dataforseo" | "ai" | "image" | "quota" | "x" | "embeddings";

export interface RunConfirm {
  id: string;
  /** "Run a site audit of kelmio.example" */
  title: string;
  /** "Crawls up to 500 pages and runs Lighthouse on 8 of them (about 10 DataForSEO credits)." */
  detail: string;
  spend: SpendKind;
  /** The tool that asked. */
  tool: string;
}

/** A confirm card as the saved turn keeps it: what was asked, and the answer (null while it waits). */
export interface RunConfirmOutcome {
  confirm: RunConfirm;
  approved: boolean | null;
}

/* ───────────────────────────── choices ───────────────────────────── */

/**
 * How a choice field is drawn:
 *   gallery  image tiles (templates) — options carry `imageUrl`;
 *   palette  colour swatches — options carry `colors` (or `colorsFrom` another field), plus optional
 *            custom colour pickers (`allowCustom`);
 *   brand    the user's brands (Brand Voices) — options carry `colors` (swatch) and `imageUrl` (logo);
 *   single   plain radio list;
 *   text     free text the user types (approvals: "what should change?", a headline) — no
 *            options; `default` is the starting text. With `editsPreview` it is the card's preview
 *            made editable (the user edits the outline or draft in place; the value is the edited
 *            Markdown).
 */
export type ChoiceFieldKind = "gallery" | "palette" | "brand" | "single" | "text";

export interface RunChoiceOption {
  /** Stable id, 1–120 chars of [A-Za-z0-9 _.:@/+-]. */
  id: string;
  label: string;
  detail?: string;
  /** gallery: the cover; brand: the logo. Same-origin only ("/carousel-refs/…", "/api/…"). */
  imageUrl?: string;
  /** palette / brand: up to 5 colours, "#rrggbb". */
  colors?: string[];
  /** palette: the swatch shows the colours of the option chosen in the field with this key (e.g. "brand"). */
  colorsFrom?: string;
  /** While this option is selected, the card's primary button reads this ("Revise", "Approve & write"). ≤ 40 chars. */
  submitLabel?: string;
}

export interface RunChoiceField {
  /** 1–32 chars of [a-z_]: the key of this field's value in the answer. */
  key: string;
  label: string;
  kind: ChoiceFieldKind;
  /** 1–60 options (none for a text field). */
  options: RunChoiceOption[];
  /** The preselected value: one of `options`' ids (or a valid custom value for an allowCustom palette; the starting text for a text field). */
  default: string;
  /** palette only: offer up to 5 colour pickers; the answer is then "custom:#rrggbb,…". */
  allowCustom?: boolean;
  /** One short line under the field's label. */
  hint?: string;
  /**
   * Shown (and sent, and validated) only while the field `field` has the value `equals` — e.g. the
   * "What should change?" notes only when "Revise" is picked. A hidden field keeps its default.
   */
  showWhen?: { field: string; equals: string };
  /** text: a multi-line box (default one line). */
  multiline?: boolean;
  /** text: the longest answer accepted (default 1,000; at most 20,000 — the server clips an offer above that). */
  maxLength?: number;
  /** text: placeholder words. */
  placeholder?: string;
  /** text: this field IS the card's preview, editable in place (an "Edit" toggle); at most one per card. */
  editsPreview?: boolean;
}

/**
 * A document the card shows above its fields (approvals): the outline or the draft the user
 * is asked to approve. Markdown, rendered by the app's own Markdown component (no raw HTML), in a
 * scrollable pane; `href` (in-app only) opens the full saved draft.
 */
export interface RunChoicePreview {
  title?: string;
  /** At most 20,000 characters (the server clips). */
  markdown: string;
  href?: string;
}

export interface RunChoice {
  /** "ch_…", minted by the server. */
  id: string;
  /** The tool that asked. */
  tool: string;
  /** "Set up your carousel" */
  title: string;
  detail?: string;
  /** 1–6 fields, shown in order. */
  fields: RunChoiceField[];
  /** The document being approved, shown above the fields. */
  preview?: RunChoicePreview;
  /** The primary button's words (default "Continue"); an option's own submitLabel wins while it is selected. */
  submitLabel?: string;
  /**
   * What going on costs, when this card is also the spend approval (approving an outline
   * writes the piece with the user's AI model). The card shows the same cost line a confirm card
   * would; answering it is the user's approval of that spend, so no second card is shown for it.
   */
  spend?: SpendKind;
}

/** A choice card as the saved turn keeps it: what was asked, and the answer (null while it waits, or never answered). */
export interface RunChoiceOutcome {
  choice: RunChoice;
  values: Record<string, string> | null;
}

/* ───────────────────────────── plans ───────────────────────────── */

/** One step of a plan: what it does, the tool it calls (when it calls one), and what it costs. */
export interface RunPlanStep {
  /** "Keyword research for “best seo tools”" — at most 120 characters. */
  title: string;
  /** The catalog tool the step calls; its progress follows that tool by name. */
  tool?: string;
  /** What running it costs. A paid step still asks on its own card when it runs. */
  spends: SpendKind | "free";
}

/**
 * A plan the user approved on plan_steps' card, before a request of several steps. Approving it
 * approves the ORDER of work, never a spend: each paid step asks again when it runs.
 */
export interface RunPlan {
  /** "pl_…", minted by the run. */
  id: string;
  /** 1–12 steps, in order. */
  steps: RunPlanStep[];
  /** The model's own estimate ("about 3 minutes"), at most 80 characters. */
  estimate?: string;
  /** When it was approved: only steps that started after it are the plan's. */
  approvedAt: string;
}

/** The longest plan a card shows. */
export const PLAN_MAX_STEPS = 12;

export type PlanStepState = "todo" | "running" | "done" | "skipped" | "error";

/**
 * Where each step of an approved plan stands, best effort: a step that names a tool is matched to
 * the run's steps of that tool, in order (the plan's second keyword_research is the run's second),
 * counting only steps that started after the approval. A step with no tool ("Write the summary")
 * reads done once a later step has started, or once the run ended with an answer. Pure, so the
 * surfaces, the saved turn and "Continue where it stopped" read the same ticks.
 */
export function planProgress(plan: Pick<RunPlan, "steps" | "approvedAt">, steps: readonly RunStep[], status: RunStatus | "starting"): PlanStepState[] {
  const after = Date.parse(plan.approvedAt);
  const ran = steps.filter(
    (s) => (s.kind === "tool" || s.kind === "wait") && !!s.tool && s.tool !== "plan_steps" && !(Date.parse(s.startedAt) < after),
  );
  const used = new Set<string>();
  const states: PlanStepState[] = plan.steps.map((p) => {
    if (!p.tool) return "todo";
    const hit = ran.find((s) => s.tool === p.tool && !used.has(s.id));
    if (!hit) return "todo";
    used.add(hit.id);
    return hit.status === "running" ? "running" : hit.status;
  });
  return states.map((state, i) => {
    if (plan.steps[i].tool) return state;
    const laterStarted = states.slice(i + 1).some((s, j) => !!plan.steps[i + 1 + j].tool && s !== "todo");
    return laterStarted || status === "done" ? "done" : "todo";
  });
}

/** "custom:#111111,#ff3b30" — 1 to 5 colours. */
export const CUSTOM_COLORS_RE = /^custom:#[0-9a-f]{6}(?:,#[0-9a-f]{6}){0,4}$/i;

/** The colours of a custom palette value, or null when `value` is not one. */
export function parseCustomColors(value: string): string[] | null {
  return CUSTOM_COLORS_RE.test(value) ? value.slice("custom:".length).split(",").map((c) => c.toLowerCase()) : null;
}

/** A text field's longest accepted answer. */
export const choiceTextMax = (field: RunChoiceField): number => Math.min(Math.max(1, field.maxLength ?? 1000), 20_000);

/** Is `value` an answer this field can take? (Server-side gate for POST …/choice; client-safe.) */
export function choiceValueValid(field: RunChoiceField, value: unknown): value is string {
  if (typeof value !== "string") return false;
  // Free text: any string up to the field's limit (the tool frames it as the user's words).
  if (field.kind === "text") return value.length <= choiceTextMax(field);
  if (value.length > 200) return false;
  if (field.options.some((o) => o.id === value)) return true;
  return field.kind === "palette" && !!field.allowCustom && CUSTOM_COLORS_RE.test(value);
}

/** Is `field` showing, given the answers so far (showWhen)? Hidden fields are not sent or validated. */
export function choiceFieldShown(field: RunChoiceField, values: Record<string, string>): boolean {
  return !field.showWhen || values[field.showWhen.field] === field.showWhen.equals;
}

/**
 * The whole answer as it counts (the server's answerChoice, and what the card shows and sends):
 * field by field in order, defaults overlaid by `given` — a field that is not showing keeps its
 * default whatever was typed into it before it hid. A showWhen names an earlier field, so each
 * condition is read against answers already settled: a hidden field's leftover value cannot show
 * another one.
 */
export function choiceValuesShown(fields: readonly RunChoiceField[], given: Record<string, string>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const f of fields) values[f.key] = choiceFieldShown(f, values) && typeof given[f.key] === "string" ? given[f.key] : f.default;
  return values;
}

/* ───────────────────────────── the saved conversation ───────────────────────────── */

/**
 * What the server saves on an assistant message (added to ChatUiMessage as optional fields, so
 * older saved conversations still load). `content` stays the answer text, so the model's
 * history and older surfaces keep working.
 */
export interface RunMessageExtras {
  runId?: string;
  runStatus?: RunStatus;
  steps?: RunStep[];
  artifacts?: RunArtifact[];
  /** Narration from tool rounds, kept for the transcript, not for the model. */
  narration?: string;
  /** Elapsed wall-clock time of the run, for "Worked for 1 min 12 s". */
  durationMs?: number;
  /**
   * A one-time line about the engine, saved on the turn that said it ("Your Claude plan runs
   * tools one at a time, so this takes longer") so the next turn knows it was already said.
   */
  engineNote?: string;
  /**
   * The spend questions this turn asked and the user's answers, so a reloaded turn still says
   * "You approved / You skipped" — the step alone only says skipped. Once the run has ended, a
   * question nobody answered (timeout, Stop, the app closed) reads as declined: nothing was spent.
   */
  confirms?: RunConfirmOutcome[];
  /** The choice cards this turn asked and the user's answers (null = never answered), same rules as `confirms`. */
  choices?: RunChoiceOutcome[];
  /** The plan the user approved for this turn (plan_steps); its ticks are planProgress over `steps`. */
  plan?: RunPlan;
}

/* ───────────────────────────── what a spend costs ───────────────────────────── */

/**
 * Plain words for each kind of spend. Every spend shows a confirm card and waits for the user's
 * answer; there is no setting that skips the card (an `ai.spend_without_asking` row an older
 * version left in `brain_prefs` is never read).
 */
export const SPEND_LABELS: Record<SpendKind, string> = {
  dataforseo: "DataForSEO credits",
  ai: "AI usage",
  image: "Image generation",
  quota: "Search Console URL Inspection quota",
  x: "X data credits",
  embeddings: "Embeddings (your OpenAI/OpenRouter key)",
};

/* ───────────────────────────── tools (server side reads these) ───────────────────────────── */

/**
 * Optional extensions to ToolMeta for these tools (added to lib/ai/tools/types.ts):
 *   cost       free | ai | dataforseo | image | quota | x | embeddings — anything but "free" asks first, every
 *              time, and counts toward the answer's paid calls;
 *   long       the tool starts or waits on a job and reports progress through `status` events;
 *   creates    the tool produces a deliverable (emits an `artifact`).
 */
export type ToolCost = "free" | SpendKind;

/** What a tool run can push while it works (handed to tools through ToolContext). */
export interface ToolReporter {
  status(text: string, done?: number, total?: number): void;
  artifact(a: Omit<RunArtifact, "id"> & { id?: string }): void;
  /** Ask the user before spending; resolves false when they decline (the tool then skips). */
  confirm(c: Omit<RunConfirm, "id" | "tool">): Promise<boolean>;
  /**
   * false when nobody can answer a confirm card here (a legacy 0.4 stream that did not ask for
   * cards): `confirm` then always resolves false, and false means "could not ask", not "declined"
   * — the tool should say that, or the model tells the user they turned down a question they
   * never saw. Absent = a card can be answered.
   */
  canAsk?: boolean;
  /**
   * True when the last `confirm` resolved false without a card because this answer already made
   * as many calls that spend credits as one answer may (lib/ai/agent/loop.ts RunLimits.maxPaidCalls)
   * — the tool should say that, not "declined". Absent = never.
   */
  overSpendLimit?(): boolean;
  /**
   * Ask the user to choose (template, colours, brand…) before the tool goes on. Resolves
   * the validated values, or null when nobody answered (timeout, Stop, the app closed). Absent on
   * reporters that cannot show a card; tools go through kit.askChoice, which handles that.
   */
  choose?(c: Omit<RunChoice, "id" | "tool">): Promise<Record<string, string> | null>;
  /**
   * The user approved this plan on its card (plan_steps): the run mints its id and
   * approval time, emits a `plan` event, and the saved turn keeps it. Absent outside a run.
   */
  plan?(p: Omit<RunPlan, "id" | "approvedAt">): void;
}

/** A tool step's summary as the transcript keeps it (the headline, never the table). */
export const stepDetailFrom = (summary: ToolSummary | undefined): string | undefined =>
  summary?.headline ? summary.headline.slice(0, 160) : undefined;

/* ───────────────────────────── helpers for surfaces ───────────────────────────── */

/**
 * The one line a surface shows while a run works (and GET /api/ai/runs?active=1's statusText).
 * The newest step event decides: a step's own earlier "running" event sits behind its "done", so
 * reading for any running event kept a finished step's label up. An answered confirm or choice no
 * longer speaks for the run either.
 */
export function liveLine(events: readonly RunEvent[]): string {
  const answered = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === "status") return e.text;
    if (e.type === "step") return e.step.status === "running" ? e.step.label : "Working…";
    if (e.type === "confirmed") answered.add(e.confirmId);
    if (e.type === "confirm" && !answered.has(e.confirm.id)) return e.confirm.title;
    if (e.type === "chosen") answered.add(e.choiceId);
    if (e.type === "choice" && !answered.has(e.choice.id)) return choiceWaitingLine(e.choice);
    if (e.type === "content" && e.delta.trim()) return "Writing the reply…";
    if (e.type === "run" && isTerminalRun(e.status)) break;
  }
  return "Working…";
}

/** The live line while a choice card waits: a card with a document is the user's approval of it. */
export const choiceWaitingLine = (choice: Pick<RunChoice, "title" | "preview">): string =>
  `${choice.preview ? "Waiting for your approval" : "Waiting for your choice"}: ${choice.title}`;

/**
 * True when `href` is an in-app path a surface should navigate to in place (no new window). A
 * model writes these hrefs, so "/\evil.example" and its kin must fail: see isAppPath.
 */
export const isInAppHref = (href: string): boolean => isAppPath(href);
