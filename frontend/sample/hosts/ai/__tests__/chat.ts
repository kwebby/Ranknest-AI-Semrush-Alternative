/** Sends AI Chat messages through the app's real run, with its own tools, cards and checks, and answers each card. */
import { answerChoice, answerConfirm, follow, startRun } from "@/lib/ai/agent/runs";
import type { RunArtifact, RunChoice, RunConfirm, RunEvent, RunStatus, RunStep, StartRunBody } from "@/lib/ai/agent/protocol";

export interface Reply {
  conversationId: string;
  status: RunStatus;
  /** The final answer, and the lines before it. */
  text: string;
  said: string[];
  steps: RunStep[];
  /** The tools that ran, in order. */
  tools: string[];
  confirms: RunConfirm[];
  choices: RunChoice[];
  files: RunArtifact[];
  error?: string;
}
export interface Answers {
  /** Whether to approve each paid step. Yes unless given. */
  approve?: (confirm: RunConfirm) => boolean;
  /** Values for a card, or null to cancel it. Its own defaults unless given. `n` counts the cards so far. */
  choose?: (choice: RunChoice, n: number) => Record<string, string> | null | undefined;
}

export async function ask(content: string, body: Partial<StartRunBody> & { message?: Partial<StartRunBody["message"]> } = {}, answers: Answers = {}): Promise<Reply> {
  const run = await startRun({ surface: "chat", property: "sc-domain:example.com", useMemory: true, ...body, message: { ...body.message, content } });
  const out: Reply = { conversationId: run.conversationId, status: "running", text: "", said: [], steps: [], tools: [], confirms: [], choices: [], files: [] };
  const rounds: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`“${content}” took too long. So far: ${JSON.stringify(out).slice(0, 600)}`)), 90_000);
    const take = (e: RunEvent) => {
      if (e.type === "content") rounds[e.round] = (rounds[e.round] ?? "") + e.delta;
      else if (e.type === "step") { const i = out.steps.findIndex((s) => s.id === e.step.id); if (i < 0) out.steps.push(e.step); else out.steps[i] = e.step; }
      else if (e.type === "artifact") out.files.push(e.artifact);
      else if (e.type === "error") out.error = e.message;
      else if (e.type === "confirm") { out.confirms.push(e.confirm); void answerConfirm(run.id, e.confirm.id, answers.approve?.(e.confirm) ?? true); }
      else if (e.type === "choice") {
        out.choices.push(e.choice);
        const given = answers.choose?.(e.choice, out.choices.length);
        void answerChoice(run.id, e.choice.id, given === null ? { cancel: true } : { values: given ?? {} });
      } else if (e.type === "run") { out.status = e.status; if (!["running", "waiting"].includes(e.status)) { clearTimeout(timer); resolve(); } }
    };
    const { replay } = follow(run, 0, (e) => setImmediate(() => take(e)));
    for (const e of replay) take(e);
  });
  out.said = rounds.filter(Boolean);
  out.text = rounds[rounds.length - 1] ?? "";
  out.tools = out.steps.map((s) => s.tool ?? "").filter(Boolean);
  return out;
}
