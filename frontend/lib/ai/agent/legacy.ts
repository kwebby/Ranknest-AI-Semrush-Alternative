/**
 * The 0.4 chat event stream, rebuilt from a run (app/api/ai/chat/route.ts, the legacy wrapper).
 *
 * X Master's chat and any client not yet moved to runs read these names (lib/ai/chat.ts
 * ChatStreamEvent): meta, memory, reasoning, content, tool_call_start, tool_result, done, error.
 * The public run events carry only a step's headline, so the full summaries, arguments and
 * reasoning come from the run's taps (./types.ts RunTap).
 *
 * An interactive request (`interactive: true`, X Master's chat) also gets the run's cards:
 * `confirm` / `confirmed` and `choice` / `chosen`, each naming the run (`runId`) the answer goes to
 * (POST /api/ai/runs/<runId>/confirm or …/choice), and `meta` carries that id too. A request that
 * is not interactive never sees them: its run refuses every spend without asking, and a choice
 * takes its defaults without one.
 *
 * Pure: no runtime imports.
 */

import type { ChatStreamEvent, ChatUsage } from "@/lib/ai/chat";
import type { RunEvent } from "./protocol";
import type { RunTap } from "./types";

/** What spans events: the meta already sent, the model it names, usage seen before the end. */
export interface LegacyStreamState {
  metaSent: boolean;
  model: string;
  usage?: ChatUsage;
  /** The run behind the stream, once known (the route sets it before the first event). */
  runId?: string;
  /** The caller shows confirm and choice cards: forward them, and name the run in `meta`. */
  interactive?: boolean;
}

/**
 * The 0.4 events one run event or tap becomes. Pure, so the mapping can be checked on its own:
 * `state` carries what spans events (the meta already sent, usage seen before the end).
 */
export function legacyEventsFor(
  item: { event: RunEvent } | { tap: RunTap },
  state: LegacyStreamState,
): ChatStreamEvent[] {
  if ("tap" in item) {
    const t = item.tap;
    if (t.kind === "tool_start") {
      return [{ type: "tool_call_start", id: t.id, name: t.name, label: t.label, group: t.group, icon: t.icon, args: t.args }];
    }
    if (t.kind === "tool_result") {
      return [{ type: "tool_result", id: t.id, summary: t.summary, ...(t.navHref ? { navHref: t.navHref } : {}) }];
    }
    return [{ type: "reasoning", delta: t.delta }];
  }
  const e = item.event;
  switch (e.type) {
    case "run":
      if (!state.metaSent) {
        state.metaSent = true;
        return [
          {
            type: "meta",
            conversationId: e.conversationId,
            model: state.model,
            ...(state.interactive && state.runId ? { runId: state.runId } : {}),
          },
        ];
      }
      // A run that ended with an answer says `done`; an error already sent its `error`; a stopped
      // one just ends, as an aborted 0.4 request did.
      return e.status === "done" ? [{ type: "done", usage: state.usage }] : [];
    case "memory":
      return [{ type: "memory", items: e.items }];
    case "content":
      return [{ type: "content", delta: e.delta }];
    case "usage":
      state.usage = e.usage;
      return [];
    case "error":
      return [{ type: "error", message: e.message }];
    // A card the caller answers on the run itself. Without a run id there is nowhere to answer,
    // so nothing goes out (the run times the question out as declined).
    case "confirm":
      return state.interactive && state.runId ? [{ type: "confirm", runId: state.runId, confirm: e.confirm }] : [];
    case "confirmed":
      return state.interactive && state.runId
        ? [{ type: "confirmed", runId: state.runId, confirmId: e.confirmId, approved: e.approved }]
        : [];
    // The choice cards go out the same way; the caller answers with POST /api/ai/runs/<runId>/choice.
    case "choice":
      return state.interactive && state.runId ? [{ type: "choice", runId: state.runId, choice: e.choice }] : [];
    case "chosen":
      return state.interactive && state.runId
        ? [{ type: "chosen", runId: state.runId, choiceId: e.choiceId, values: e.values }]
        : [];
    // Steps, status lines and artifacts have no 0.4 name: a 0.4 client never saw them.
    default:
      return [];
  }
}
