/**
 * A saved AI chat as a Markdown document (the chat menu's "Save to Library" and "Download
 * Markdown", and the chat_export tool).
 *
 * What the user saw, and nothing else: their own words (with the names of files they attached
 * and the title of a page they included), each answer, the step lines of "What I looked at", the
 * cards they answered ("You approved: …" — never what was typed into them), an approved plan with
 * its ticks, and the files it made as links. Never the hidden parts of a turn: the model's
 * narration and reasoning, tool arguments and raw results, the Brain's recall text, the page
 * context's rows, the system prompt, usage or ids.
 *
 * One builder (`chatToMarkdown`, pure) and one way into the Library (`fileChatExport`), shared by
 * GET/POST /api/ai/chat/export and lib/ai/tools/chatrun.ts.
 *
 * Server-only.
 */

import type { ChatConversation, ChatUiMessage } from "@/lib/ai/chat";
import { scopeLabel } from "@/lib/brain/scope";
import { registerLibraryFile, type RegisteredLibraryFile } from "@/lib/library/store";
import { planProgress, type ArtifactKind, type PlanStepState } from "./protocol";

const KIND_WORDS: Record<ArtifactKind, string> = {
  pdf: "PDF",
  csv: "CSV",
  zip: "Zip",
  doc: "Document",
  flow: "AI Flow document",
  carousel: "Carousel",
  audit: "Site audit",
  image: "Image",
  llms: "llms.txt",
  link: "Link",
};

const TICK: Record<PlanStepState, string> = { done: "[x]", skipped: "[ ]", error: "[ ]", running: "[ ]", todo: "[ ]" };
const TICK_NOTE: Partial<Record<PlanStepState, string>> = { skipped: " (skipped)", error: " (failed)", running: " (not finished)" };

/** One line, no Markdown that could restructure the document (link brackets, headings, tables). */
const flat = (value: unknown, max = 300): string => {
  const t = String(value ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[[\]|]/g, (c) => `\\${c}`);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** "12 Oct 2026, 14:05" on the user's machine's clock (the server runs on it). */
const when = (iso: string | undefined | null): string => {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};

const kb = (bytes: number): string => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/** A link target the document may carry: an app path or a web address, nothing else. */
const linkTarget = (href: unknown): string | null => {
  const h = typeof href === "string" ? href.trim() : "";
  if (/^\/(?![/\\])[^\s()<>]{0,500}$/.test(h) || /^https?:\/\/[^\s()<>]{1,500}$/.test(h)) return h;
  return null;
};

/** The user's words as a quote: their own Markdown kept, but never a heading of the document. */
const quoted = (text: string): string =>
  text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");

const STOPPED: Partial<Record<NonNullable<ChatUiMessage["runStatus"]>, string>> = {
  interrupted: "This answer stopped before it finished: the app was closed.",
  cancelled: "This answer was stopped.",
  error: "This answer ended with an error.",
  running: "This answer was still being written when the chat was exported.",
  waiting: "This answer was waiting for an answer when the chat was exported.",
};

function assistantBlock(m: ChatUiMessage): string[] {
  const out: string[] = ["### RanknestAI"];
  if (m.plan?.steps?.length) {
    const states = planProgress(m.plan, m.steps ?? [], m.runStatus ?? "done");
    out.push(
      `**Plan you approved**${m.plan.estimate ? ` (${flat(m.plan.estimate, 80)})` : ""}:`,
      ...m.plan.steps.map((p, i) => `- ${TICK[states[i]]} ${i + 1}. ${flat(p.title, 140)}${p.spends !== "free" ? " — costs credits, asked when it ran" : ""}${TICK_NOTE[states[i]] ?? ""}`),
      "",
    );
  }
  const lines: string[] = [];
  // The plan above already says what plan_steps did.
  for (const s of (m.steps ?? []).filter((x) => !(m.plan && x.tool === "plan_steps"))) {
    const state = s.status === "skipped" ? " (skipped)" : s.status === "error" ? " (failed)" : s.status === "running" ? " (stopped here)" : "";
    lines.push(`- ${flat(s.label, 140)}${s.detail ? ` — ${flat(s.detail, 200)}` : ""}${state}`);
  }
  // Older replies kept their tool cards instead of steps: their labels and headlines only.
  if (!m.steps?.length) for (const r of m.toolRuns ?? []) lines.push(`- ${flat(r.label, 140)}${r.summary?.headline ? ` — ${flat(r.summary.headline, 200)}` : ""}`);
  for (const c of m.choices ?? []) {
    const outcome = c.values ? (c.choice.preview ? "You approved" : "You chose") : "Not chosen";
    const revised = c.values && Object.values(c.values).includes("revise") ? "You asked for changes" : null;
    lines.push(`- ${revised ?? outcome}: ${flat(c.choice.title, 160)}`);
  }
  for (const c of m.confirms ?? []) lines.push(`- ${c.approved ? "You approved" : "Not run"}: ${flat(c.confirm.title, 160)}`);
  if (lines.length) out.push("**What I looked at:**", ...lines, "");
  const answer = (m.content ?? "").trim();
  if (answer) out.push(answer, "");
  const made = (m.artifacts ?? []).map((a) => {
    const target = linkTarget(a.href);
    const title = flat(a.title || KIND_WORDS[a.kind] || "File", 160);
    return `- ${KIND_WORDS[a.kind] ?? "File"}: ${target ? `[${title}](${target})` : title}`;
  });
  if (made.length) out.push("**Made:**", ...made, "");
  const stopped = m.runStatus ? STOPPED[m.runStatus] : undefined;
  if (stopped) out.push(`_${stopped}_`, "");
  return out;
}

function memberBlock(m: ChatUiMessage): string[] {
  const out: string[] = [`### You${m.createdAt ? ` · ${when(m.createdAt)}` : ""}`];
  if (m.content?.trim()) out.push(quoted(m.content));
  const extras: string[] = [];
  for (const a of m.attachments ?? []) extras.push(`Attached: ${flat(a.name, 120)} (${kb(Number(a.bytes) || 0)})`);
  if (m.pageContext?.title) extras.push(`Included the page: ${flat(m.pageContext.title, 160)}`);
  for (const r of m.references ?? []) extras.push(r.type === "tool" ? `Asked for the tool: ${flat(r.label, 80)}` : `Pointed at the chat: ${flat(r.title, 120)}`);
  if (extras.length) out.push("", ...extras.map((e) => `- ${e}`));
  out.push("");
  return out;
}

/** The whole chat as Markdown. `place` is whose chat it is ("kelmio.example", "General"). */
export function chatToMarkdown(conversation: ChatConversation, opts: { place: string; exportedAt?: Date }): string {
  const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
  const asked = messages.filter((m) => m.role === "user").length;
  const started = when(conversation.createdAt ?? messages[0]?.createdAt);
  const out: string[] = [
    `# ${flat(conversation.title || "Conversation", 160)}`,
    "",
    `AI chat about ${flat(opts.place, 120)}${started ? ` · started ${started}` : ""} · ${asked} message${asked === 1 ? "" : "s"}`,
    `Exported from RanknestAI on ${when((opts.exportedAt ?? new Date()).toISOString())}.`,
    "",
    "---",
    "",
  ];
  for (const m of messages) {
    if (m.role === "user") out.push(...memberBlock(m));
    else if (m.role === "assistant") out.push(...assistantBlock(m));
  }
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

/**
 * The Library card's preview: the conversation as plain lines ("You: …", "RanknestAI: …"), the
 * Library draws it as text, so Markdown symbols would only show as symbols there.
 */
export function chatExcerpt(conversation: ChatConversation, max = 600): string {
  const lines: string[] = [];
  let used = 0;
  for (const m of conversation.messages ?? []) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = String(m.content ?? "")
      .replace(/[#*_`>|[\]]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    const line = `${m.role === "user" ? "You" : "RanknestAI"}: ${text}`;
    const room = max - used;
    if (room < 40) break;
    lines.push(line.length > room ? `${line.slice(0, room - 1)}…` : line);
    used += Math.min(line.length, room) + 1;
  }
  return lines.join("\n");
}

/** "Best SEO tools for dentists" → "best-seo-tools-for-dentists.md" (never empty, never a path). */
export function chatExportName(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "-")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${slug || "ai-chat"}.md`;
}

/** Whose chat it is, in words: its saved property label, else its Brain's name. */
export const chatPlace = (conversation: Pick<ChatConversation, "property">, scope: string): string =>
  (typeof conversation.property === "string" && conversation.property.trim()) || scopeLabel(scope);

/**
 * File the chat in the Library of the Brain it is filed in (never the header's), as a Markdown
 * document. The same chat exported twice with nothing new is the same bytes only within a minute
 * (the header carries the export time), so the Library may keep one copy per export.
 */
export async function fileChatExport(
  saved: { conversation: ChatConversation; scope: string },
  register: typeof registerLibraryFile = registerLibraryFile,
): Promise<{ registered: RegisteredLibraryFile; markdown: string; fileName: string }> {
  const { conversation, scope } = saved;
  const markdown = chatToMarkdown(conversation, { place: chatPlace(conversation, scope) });
  const fileName = chatExportName(conversation.title || "AI chat");
  const answered = conversation.messages.filter((m) => m.role === "user").length;
  const registered = await register({
    buf: markdown,
    fileName,
    mime: "text/markdown",
    kind: "md",
    title: `${(conversation.title || "AI chat").replace(/\s+/g, " ").trim().slice(0, 180)} (chat export)`,
    origin: "chat",
    sourceKind: "chat",
    sourceId: conversation.id,
    scope,
    property: typeof conversation.property === "string" ? conversation.property : null,
    preview: { excerpt: chatExcerpt(conversation) },
    meta: { report: "chat-export", conversationId: conversation.id, messages: answered },
  });
  return { registered, markdown, fileName };
}
