/**
 * Paid lookups that are running, or have something waiting for a person: answers that couldn't be saved,
 * or engines that were asked when the app stopped. Server-only, and free: nothing here asks an engine or
 * an AI model. Saving uses what's on disk, never text sent by the page.
 */

import { roundUsd } from "@/lib/dataforseo/prices";
import { changeOnce, discardWork, isOnDisk, isRunningWork, ownWork, ownWorks, type PaidOwner, type PaidWork } from "./paid";
import { saveFanoutRun } from "./runs";
import { saveAnswer, unreadableIn, type KeptAnswer, type LookupOrder } from "./service";
import type { FanoutAnswer, FanoutEngine } from "./types";

/** An engine that was asked, with no reply when the app stopped. */
export const CUT_OFF = "The app stopped before this answer came back. It may have been charged.";

export interface HeldLookup {
  runId: string;
  keyword: string;
  engines: FanoutEngine[];
  /** running: it's still being done. waiting: somebody has to save or discard it. */
  state: "running" | "waiting";
  /** Paid for, but not saved yet. */
  answers: FanoutAnswer[];
  /** Saved already. */
  saved: FanoutEngine[];
  /** Asked, with no answer when the app stopped. They may have been charged. */
  cutOff: FanoutEngine[];
  failed: { engine: FanoutEngine; message: string }[];
  /** Replies that came back and couldn't be made into an answer. They may have been charged. They can be read, copied or discarded. */
  unreadable: { engine: FanoutEngine; reply: string }[];
  /** What the answers here cost. */
  cost: number;
  startedAt: string;
  /** It's on disk. If not, closing the app would lose it. */
  onDisk: boolean;
}

const kept = (work: PaidWork<LookupOrder>): KeptAnswer[] => work.parts.filter((p) => p.state === "kept").map((p) => p.data as KeptAnswer);
const enginesIn = (work: PaidWork<LookupOrder>, state: string): FanoutEngine[] => work.parts.filter((p) => p.state === state).map((p) => p.name as FanoutEngine);

/** This site's paid lookups, oldest first. */
export function heldLookups(owner: PaidOwner): HeldLookup[] {
  return ownWorks<LookupOrder>(owner, "lookup").map((w) => {
    const running = isRunningWork(w.id);
    const answers = running ? [] : kept(w).map((k) => k.answer);
    return {
      runId: w.id,
      keyword: w.order.keyword,
      engines: w.order.engines,
      state: running ? "running" : "waiting",
      answers,
      saved: enginesIn(w, "saved"),
      cutOff: running ? [] : enginesIn(w, "sent"),
      failed: w.parts.filter((p) => p.state === "failed").map((p) => ({ engine: p.name as FanoutEngine, message: p.note ?? "It failed." })),
      unreadable: running ? [] : unreadableIn(w),
      cost: roundUsd(answers.reduce((n, a) => n + (a.cost || 0), 0)),
      startedAt: w.startedAt,
      onDisk: isOnDisk(w.id),
    };
  });
}

/**
 * Saves a lookup's paid answers again. Each is saved once, however often this is called and whatever
 * became of an earlier save. What couldn't be saved stays. Once everything is saved, so is the lookup
 * itself (with any engine that was cut off). Its record is then removed, unless it has a reply that
 * couldn't be read: only discarding removes that.
 */
export function saveHeldLookup(owner: PaidOwner, runId: string): Promise<{ saved: FanoutEngine[]; left: FanoutEngine[] }> {
  return changeOnce<LookupOrder, { saved: FanoutEngine[]; left: FanoutEngine[] }>(owner, "lookup", runId, "save", async (keeper) => {
    const { work } = keeper;
    const saved: FanoutEngine[] = [];
    const left: FanoutEngine[] = [];
    const answers = kept(work).map((k) => k.answer);
    for (const { answer, kinds } of kept(work)) {
      try {
        await saveAnswer(answer, kinds);
        keeper.saved(answer.engine, answer.cost || 0);
        saved.push(answer.engine);
      } catch (err) {
        console.error("[fanout] could not save a kept answer:", (err as Error)?.message ?? err);
        left.push(answer.engine);
      }
    }
    if (left.length) return { saved, left };
    const failed = work.parts.flatMap((p) => (p.state === "failed" || p.state === "sent" ? [{ engine: p.name as FanoutEngine, message: p.state === "sent" ? CUT_OFF : (p.note ?? "It failed.") }] : []));
    const { keyword, market, engines } = work.order;
    const answered = enginesIn(work, "saved").length;
    if (answered) {
      await saveFanoutRun({ id: work.id, scope: work.scope, keyword, market, engines, failed, answered, cost: roundUsd(work.parts.reduce((n, p) => n + (p.cost ?? 0), 0)), createdAt: answers[0]?.createdAt ?? work.startedAt }).catch((err) =>
        console.error("[fanout] could not save a run's record:", (err as Error)?.message ?? err),
      );
    }
    if (!unreadableIn(work).length) keeper.close();
    return { saved, left };
  });
}

/** Discards a lookup's answers for good. Only after someone was told what would be lost, and said yes. */
export const discardHeldLookup = (owner: PaidOwner, runId: string): Promise<void> => discardWork(owner, "lookup", runId);

/** What discarding it would lose. */
export function wouldLose(owner: PaidOwner, runId: string): { answers: FanoutEngine[]; unreadable: FanoutEngine[]; cutOff: FanoutEngine[]; cost: number } {
  const work = ownWork<LookupOrder>(owner, "lookup", runId);
  const answers = kept(work).map((k) => k.answer);
  return { answers: answers.map((a) => a.engine), unreadable: unreadableIn(work).map((r) => r.engine), cutOff: enginesIn(work, "sent"), cost: roundUsd(answers.reduce((n, a) => n + (a.cost || 0), 0)) };
}
