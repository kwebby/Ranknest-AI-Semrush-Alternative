/**
 * The "chatrun" tool family — the chat run itself:
 *
 *   plan_steps   before a request of 3+ tool calls, or more than one paid tool, the model lays out
 *                the steps and the user approves them on a card (kit.askApproval: Approve, Ask
 *                for changes with notes — the model plans again —, or Cancel). The card carries no
 *                `spend`: approving a plan is not approving a spend, and every paid step still
 *                asks on its own card when it runs. An approved plan goes to the run
 *                (ctx.report.plan → a `plan` event, saved on the turn), where the transcript ticks
 *                its steps as the matching tools finish (protocol.ts planProgress). A plan of one
 *                or two steps with at most one paid one gets no card at all.
 *   chat_export  a chat of this property (default: this one) as a Markdown document in the
 *                Library (lib/ai/agent/export.ts — what the user saw, nothing hidden).
 *
 * The property and the Brain come from ctx, never from arguments; another property's chat answers
 * as one that does not exist (chat_read's rule).
 *
 * Server-only.
 */

import { SPEND_LABELS, PLAN_MAX_STEPS, type RunPlanStep, type SpendKind } from "@/lib/ai/agent/protocol";
import { fileChatExport } from "@/lib/ai/agent/export";
import { TOOL_META } from "./catalog";
import { refOf } from "./docs";
import { artifact, askApproval, clean, define, hint, isToolResult, libraryHref, plural, scopeOf, str } from "./kit";
import { services } from "./services";
import type { ToolArgs, ToolContext, ToolDefinition, ToolParameterSchema, ToolResult } from "./types";

/* ───────────────────────────── plan_steps ───────────────────────────── */

const SPENDS = ["free", ...Object.keys(SPEND_LABELS)] as readonly string[];

/** A card is for a plan of at least this many steps… */
export const PLAN_MIN_STEPS = 3;
/** …or with at least this many paid ones. */
export const PLAN_MIN_PAID = 2;
/** How often the user can ask for changes before the card offers only Approve or Cancel. */
export const PLAN_MAX_REVISIONS = 3;

const planParams: ToolParameterSchema = {
  type: "object",
  properties: {
    steps: {
      type: "array",
      description: `The steps, in order (at most ${PLAN_MAX_STEPS}).`,
      items: {
        type: "object",
        properties: {
          title: { type: "string", description: "What the step does, in plain words (\"Find keyword ideas for best seo tools\")." },
          tool: { type: "string", description: "The tool it calls, by name, when it calls one." },
          spends: { type: "string", enum: SPENDS, description: "What running it costs: free, or the kind of credits its own card will ask about." },
        },
        required: ["title"],
      },
    },
    estimate: { type: "string", description: "Optional: about how long it takes (\"about 3 minutes\")." },
  },
  required: ["steps"],
};

/** Plans shown per run, for the revision limit. Bounded: the oldest runs go first. */
const g = globalThis as typeof globalThis & { __rnPlanCards?: Map<string, number> };
function cardsShown(ctx: ToolContext): number {
  return (g.__rnPlanCards ??= new Map()).get(ctx.runId || ctx.conversationId || "") ?? 0;
}
function countCard(ctx: ToolContext): void {
  const map = (g.__rnPlanCards ??= new Map());
  const key = ctx.runId || ctx.conversationId || "";
  const n = (map.get(key) ?? 0) + 1;
  // Re-inserted, so the newest runs stay when the map is trimmed.
  map.delete(key);
  map.set(key, n);
  while (map.size > 200) map.delete(map.keys().next().value as string);
}

/** The steps as the model sent them (a list of objects, or of plain titles, or a JSON string of one). */
function rawSteps(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return value.split(/\n+/).map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "")).filter((l) => l.trim());
    }
  }
  return [];
}

/**
 * One step as the card shows it: its title, the tool by name, and what it costs — the catalog's
 * own cost when it knows the tool (the model's word only for a tool it does not list).
 */
function stepOf(raw: unknown): RunPlanStep | null {
  const o = typeof raw === "string" ? { title: raw } : raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!o) return null;
  const title = clean(str(o.title, o.step, o.name, o.description), 120);
  if (!title) return null;
  const name = str(o.tool).toLowerCase();
  const tool = /^[a-z0-9_]{1,64}$/.test(name) && name !== "plan_steps" ? name : undefined;
  const known = tool ? TOOL_META[tool] : undefined;
  const claimed = str(o.spends, o.cost).toLowerCase();
  const spends = known ? ((known.cost ?? "free") as SpendKind | "free") : SPENDS.includes(claimed) ? (claimed as SpendKind | "free") : "free";
  return { title, ...(tool ? { tool } : {}), spends };
}

/** The checklist the card shows: each step, the tool by its label, and what it costs. */
export function planMarkdown(steps: readonly RunPlanStep[], estimate?: string): string {
  const paid = steps.filter((s) => s.spends !== "free").length;
  const lines = steps.map((s, i) => {
    const tool = s.tool ? TOOL_META[s.tool]?.label ?? s.tool : null;
    const cost = s.spends === "free" ? "free" : `**costs ${SPEND_LABELS[s.spends]}** — asked when it runs`;
    return `- [ ] ${i + 1}. ${s.title}${tool ? ` · ${tool}` : ""} — ${cost}`;
  });
  return [
    ...lines,
    "",
    paid
      ? `${plural(paid, "step")} cost credits. Each asks you on its own card when it runs; approving the plan spends nothing.`
      : "Nothing here costs credits.",
    ...(estimate ? [`Estimate: ${estimate}.`] : []),
  ].join("\n");
}

export const planStepsTool = define("plan_steps", planParams, async (args: ToolArgs, ctx: ToolContext): Promise<ToolResult> => {
  const given = rawSteps(args.steps);
  if (given.length > PLAN_MAX_STEPS) {
    return hint(
      `Not run: a plan holds at most ${PLAN_MAX_STEPS} steps, and this one has ${given.length}.`,
      undefined,
      "Group the work into fewer, larger steps and call plan_steps again; run nothing before that.",
    );
  }
  const steps = given.map(stepOf).filter((s): s is RunPlanStep => !!s);
  const paid = steps.filter((s) => s.spends !== "free").length;
  if (!steps.length) return hint("Not run: the plan has no steps.", undefined, "Call plan_steps with the steps in order, or just answer.");
  if (steps.length < PLAN_MIN_STEPS && paid < PLAN_MIN_PAID) {
    return hint(
      `Not run: no plan card for ${plural(steps.length, "step")} — just run ${steps.length === 1 ? "it" : "them"}.`,
      undefined,
      `A plan card is for ${PLAN_MIN_STEPS} or more steps, or more than one step that costs credits. Go ahead with the request now; a paid step still asks the user on its own card.`,
    );
  }
  const estimate = clean(str(args.estimate), 80);
  if (!ctx.report?.choose || ctx.report.canAsk === false) {
    return {
      summary: {
        headline: "No plan card in this chat: go ahead step by step",
        note: "This chat cannot show the user a plan card. Do the request one step at a time; anything that costs credits cannot be asked here and will not run.",
      },
    };
  }
  const shown = cardsShown(ctx);
  countCard(ctx);
  const allowRevise = shown < PLAN_MAX_REVISIONS;
  const answer = await askApproval(ctx, {
    title: `Plan: ${plural(steps.length, "step")}${paid ? ` · ${paid} that cost${paid === 1 ? "s" : ""} credits` : ""}`,
    detail: "Approve it and I'll work through it in this order. Every step that costs credits still asks you on its own card when it runs.",
    preview: { title: "The plan", markdown: planMarkdown(steps, estimate || undefined) },
    approveLabel: "Approve plan",
    reviseLabel: "Ask for changes",
    reviseDetail: "I'll plan it again with your notes",
    allowRevise,
    editable: false,
  });
  if (isToolResult(answer)) {
    // Cancel or nobody answering: the user did not want this plan. Stop and anything else as is.
    if (/^Not continued:/.test(answer.summary.headline)) {
      return hint(
        "Not continued: the user cancelled the plan.",
        undefined,
        "Run none of its steps and call no other tool for this request. Say in one line that nothing was done; the user can ask again.",
      );
    }
    return answer;
  }
  if (answer.decision === "revise") {
    const notes = clean(answer.notes, 1500);
    return {
      summary: {
        headline: "Changes asked for the plan",
        note: [
          "The user asked for changes to the plan before anything runs.",
          notes ? `Their notes on it: “${notes}”` : "They left no notes: ask them in one line what to change.",
          `Call plan_steps again with the plan changed as they asked, and run no other tool until it is approved.${shown + 1 >= PLAN_MAX_REVISIONS ? " This is the last change the card offers: the next card is Approve or Cancel." : ""}`,
        ].join(" "),
      },
    };
  }
  ctx.report.plan?.({ steps, ...(estimate ? { estimate } : {}) });
  return {
    summary: {
      headline: `Plan approved: ${plural(steps.length, "step")}`,
      note: [
        "The user approved this plan. Run it now, in this order, and call plan_steps no more for this request:",
        ...steps.map((s, i) => `${i + 1}. ${s.title}${s.tool ? ` (${s.tool})` : ""}${s.spends !== "free" ? " — costs credits: its own card asks the user when it runs" : ""}`),
        "Approving the plan approved no spend. If the user skips a paid step, carry on with the rest and say what was not done.",
      ].join("\n"),
    },
  };
});

/* ───────────────────────────── chat_export ───────────────────────────── */

const exportParams: ToolParameterSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "Another chat of this property, by id or its /ai/chat?c=… link. Default: this chat." },
  },
};

export const chatExportTool = define("chat_export", exportParams, async (args, ctx) => {
  const s = services();
  const scope = scopeOf(ctx);
  const asked = refOf(str(args.id, args.conversation, args.conversation_id)).ref;
  const id = asked || ctx.conversationId || "";
  if (!id || !/^[A-Za-z0-9_.:-]{1,200}$/.test(id)) return hint("Which chat? Pass its id, or call chat_export with no id for this chat.", "/ai/chat");
  const saved = await s.loadConversation(id).catch(() => null);
  // Another property's chat answers exactly as one that does not exist.
  if (!saved || saved.scope !== scope) {
    if (!asked) return hint("This chat is not saved in AI chat, so it can't be exported from here.", "/ai/chat", "X Master keeps its own threads. Say so in one line.");
    return hint(`No saved chat “${clean(id, 60)}” for this property.`, "/ai/chat", "AI chat exports only this property's chats. Find one with chat_read {query}.");
  }
  let filed: Awaited<ReturnType<typeof fileChatExport>>;
  try {
    filed = await fileChatExport(saved, s.registerLibraryFile);
  } catch (err) {
    return hint(`Not saved: the Library could not file the chat (${clean((err as Error)?.message ?? err, 120)}).`, "/library", "Nothing was filed.");
  }
  const { registered, fileName, markdown } = filed;
  const item = registered.item;
  const title = clean(saved.conversation.title || "AI chat", 90);
  artifact(ctx, {
    id: `library:${registered.id}`,
    kind: "doc",
    title: item.title,
    href: libraryHref(item),
    libraryId: registered.id,
    ...(registered.seq ? { librarySeq: registered.seq } : {}),
    preview: { excerpt: clean(markdown.split("\n").slice(2, 4).join(" "), 200) },
  });
  const turns = saved.conversation.messages.filter((m) => m.role === "user").length;
  return {
    raw: { conversationId: saved.conversation.id, libraryId: registered.id },
    summary: {
      headline: `${registered.deduped ? "Already in the Library" : "Saved"}: chat “${title}” as ${fileName}${registered.seq ? ` (Library #${registered.seq})` : ""}`,
      note: `A Markdown document of ${saved.conversation.id === ctx.conversationId ? "this chat" : "that chat"} (${plural(turns, "message")} from the user, each answer, the steps it took and links to what it made; nothing hidden), filed in this property's Library. The card below opens and downloads it.`,
      link: { href: libraryHref(item), label: "Open in the Library" },
    },
  };
});

export const chatrunTools: ToolDefinition[] = [planStepsTool, chatExportTool];
