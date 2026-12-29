/**
 * Builds the assistant message a run saves, from the same events the surfaces render — so the
 * saved turn and the live one read the same.
 *
 * Narration vs answer follows the surfaces' rule (components/aichat/runState.ts): a round of model
 * text is narration when a step STARTED after its last delta ("I'll check Search Console" — then
 * a tool ran); the last round with no step after it is the answer. `content` stays the answer, so
 * the model's history and older surfaces keep working; narration goes in its own field.
 *
 * Server-only (pure, no runtime imports).
 */

import type { ChatMemoryItem, ChatToolRun, ChatUiMessage } from "@/lib/ai/chat";
import type { ToolGroup, ToolSummary } from "@/lib/ai/tools/types";
import {
  isTerminalRun,
  type RunArtifact,
  type RunChoiceOutcome,
  type RunConfirmOutcome,
  type RunEvent,
  type RunPlan,
  type RunStatus,
  type RunStep,
} from "./protocol";
import type { RunTap } from "./types";

/** A saved tool summary keeps at most this many table rows (the transcript never shows tables). */
const SAVED_TABLE_ROWS = 100;

function clipSummary(summary: ToolSummary): ToolSummary {
  if (!summary.table || summary.table.rows.length <= SAVED_TABLE_ROWS) return summary;
  return { ...summary, table: { ...summary.table, rows: summary.table.rows.slice(0, SAVED_TABLE_ROWS) } };
}

export class TurnRecorder {
  private readonly steps = new Map<string, RunStep>();
  private readonly stepStarts: number[] = [];
  private readonly rounds = new Map<number, { text: string; lastSeq: number }>();
  private readonly artifacts = new Map<string, RunArtifact>();
  private readonly toolRuns = new Map<string, ChatToolRun>();
  private readonly confirms = new Map<string, RunConfirmOutcome>();
  private readonly choices = new Map<string, RunChoiceOutcome>();
  private memories: ChatMemoryItem[] = [];
  /** The plan the user approved this turn (the newest, if the model planned again). */
  private plan: RunPlan | null = null;
  status: RunStatus = "running";
  engineNote?: string;
  /** True once any artifact was announced — the turn wrote a deliverable. */
  madeDeliverable = false;

  apply(e: RunEvent): void {
    switch (e.type) {
      case "run":
        this.status = e.status;
        break;
      case "memory":
        this.memories = e.items;
        break;
      case "step": {
        if (!this.steps.has(e.step.id)) this.stepStarts.push(e.seq);
        this.steps.set(e.step.id, { ...this.steps.get(e.step.id), ...e.step });
        break;
      }
      case "content": {
        const r = this.rounds.get(e.round) ?? { text: "", lastSeq: 0 };
        this.rounds.set(e.round, { text: r.text + e.delta, lastSeq: e.seq });
        break;
      }
      case "artifact":
        this.artifacts.set(e.artifact.id, e.artifact);
        this.madeDeliverable = true;
        break;
      case "confirm":
        this.confirms.set(e.confirm.id, { confirm: e.confirm, approved: this.confirms.get(e.confirm.id)?.approved ?? null });
        break;
      case "confirmed": {
        const c = this.confirms.get(e.confirmId);
        if (c) this.confirms.set(e.confirmId, { ...c, approved: e.approved });
        break;
      }
      case "choice":
        this.choices.set(e.choice.id, { choice: e.choice, values: this.choices.get(e.choice.id)?.values ?? null });
        break;
      case "chosen": {
        const c = this.choices.get(e.choiceId);
        if (c) this.choices.set(e.choiceId, { ...c, values: e.values });
        break;
      }
      case "plan":
        this.plan = e.plan;
        break;
      default:
        break;
    }
  }

  tap(t: RunTap): void {
    if (t.kind === "tool_start") {
      this.toolRuns.set(t.id, {
        id: t.id,
        name: t.name,
        label: t.label,
        group: t.group as ToolGroup,
        icon: t.icon,
        args: t.args,
        status: "running",
      });
    } else if (t.kind === "tool_result") {
      const run = this.toolRuns.get(t.id);
      if (run) this.toolRuns.set(t.id, { ...run, status: "done", summary: clipSummary(t.summary), navHref: t.navHref });
    }
  }

  /** The text so far, split the surfaces' way. */
  split(): { answer: string; narration: string } {
    const ordered = [...this.rounds.entries()].sort((a, b) => a[0] - b[0]);
    const told: string[] = [];
    let answer = "";
    for (const [, round] of ordered) {
      const text = round.text.trim();
      if (!text) continue;
      const ledToTools = this.stepStarts.some((seq) => seq > round.lastSeq);
      if (ledToTools) told.push(text);
      else answer = round.text;
    }
    return { narration: told.join("\n\n"), answer };
  }

  get stepCount(): number {
    return this.steps.size;
  }

  /** Steps still marked running when the run ended are closed: stopped, failed or cut off. */
  closeOpenSteps(at: string, detail: string): RunStep[] {
    const closed: RunStep[] = [];
    for (const [id, step] of this.steps) {
      if (step.status !== "running") continue;
      const done: RunStep = { ...step, status: "error", detail: step.detail ?? detail, endedAt: at };
      this.steps.set(id, done);
      closed.push(done);
    }
    return closed;
  }

  /**
   * The assistant message as it stands. `final` applies the end-of-run rule that a turn must not
   * end on narration alone: when the answer round said nothing, the narration becomes the answer.
   */
  message(base: { id: string; runId: string; createdAt: string; model?: string; durationMs?: number; final?: boolean }): ChatUiMessage {
    let { answer, narration } = this.split();
    if (base.final && this.status === "done" && !answer.trim() && narration) {
      answer = narration;
      narration = "";
    }
    const toolRuns = [...this.toolRuns.values()].map((r) => (r.status === "running" && isTerminalRun(this.status) ? { ...r, status: "error" as const } : r));
    // The end resolves a waiting confirm as declined a tick after the final snapshot is taken.
    const confirms = [...this.confirms.values()].map((c) => (c.approved === null && isTerminalRun(this.status) ? { ...c, approved: false } : c));
    // A choice keeps null both while it waits and once the run ended without one: either way
    // nothing was chosen, and the surfaces tell the two apart by the turn's status.
    const choices = [...this.choices.values()];
    return {
      id: base.id,
      role: "assistant",
      content: answer,
      ...(base.model ? { model: base.model } : {}),
      createdAt: base.createdAt,
      ...(this.memories.length ? { memories: this.memories } : {}),
      ...(toolRuns.length ? { toolRuns } : {}),
      runId: base.runId,
      runStatus: this.status,
      steps: [...this.steps.values()],
      artifacts: [...this.artifacts.values()],
      ...(narration ? { narration } : {}),
      ...(base.durationMs != null ? { durationMs: base.durationMs } : {}),
      ...(this.engineNote ? { engineNote: this.engineNote } : {}),
      ...(confirms.length ? { confirms } : {}),
      ...(choices.length ? { choices } : {}),
      ...(this.plan ? { plan: this.plan } : {}),
    };
  }
}
