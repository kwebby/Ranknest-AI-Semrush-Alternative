"use client";

/**
 * What X Master is still making for this page, and what stopped part-way (./paid). It shows up when the
 * page is opened again, in place of a new price. Nothing here can pay for anything: "Finish for free" only
 * uses what was already bought.
 */

import { useRef, useState } from "react";
import { StatusMark } from "@/components/v2/StatusMark";
import type { PaidView, PaidWork as Work } from "./paid";
import { Button, ConfirmDialog, Notice, Spinner, timeAgo } from "./ui";

const ago = (at: number): string => timeAgo(new Date(at).toISOString());

/** Why a job stopped, and what that means for money. */
export function stoppedWords(job: Pick<PaidView, "problem" | "unsure" | "kept">): string {
  return [
    job.problem ? `${job.problem.replace(/[.\s]*$/, "")}.` : "",
    job.unsure ? "It may already have been charged." : "",
    job.kept ? "What was already paid for is kept, and won't be paid for again." : "",
  ].filter(Boolean).join(" ");
}

export function PaidWork({ work, jobs = work.jobs }: {
  work: Work;
  /** Only these, when the page already shows the others where they belong. */
  jobs?: readonly PaidView[];
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; why: string } | null>(null);
  const [dropping, setDropping] = useState<PaidView | null>(null);
  /** Before the buttons can be drawn as busy: two quick presses must be one. */
  const running = useRef(false);
  // One that another window has just been given isn't news here.
  const shown = jobs.filter((job) => job.state !== "done");
  if (!shown.length && !work.unknown) return null;

  async function run(job: PaidView, action: (job: PaidView) => Promise<string | null>) {
    if (running.current) return;
    running.current = true;
    setBusy(job.id);
    setProblem(null);
    const why = await action(job);
    running.current = false;
    setBusy(null);
    if (why) setProblem({ id: job.id, why });
  }

  return (
    <section aria-label="Work in progress" className="flex flex-col gap-2 text-xs">
      {work.unknown && <Notice tone="bad">RanknestAI can&apos;t check what&apos;s already being made. It&apos;s trying again, and it won&apos;t pay for anything until it can.</Notice>}
      {shown.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line2 bg-panel">
          {shown.map((job) => (
            <li key={job.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 leading-[18px]">
              {job.state === "running" ? (
                <span role="status" className="flex min-w-0 flex-1 items-start gap-2 [overflow-wrap:anywhere]">
                  <Spinner className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    <span className="font-medium">{job.label}</span>{" "}
                    <span className="text-ink2">is still being made (started {ago(job.startedAt)}). It&apos;ll be here when it&apos;s ready, and you won&apos;t pay again.</span>
                  </span>
                </span>
              ) : (
                <>
                  <span className="min-w-0 flex-[1_1_240px] [overflow-wrap:anywhere]">
                    <StatusMark tone="mid" wrap className="font-medium">{job.label} didn&apos;t finish</StatusMark>
                    <span className="block text-ink2">{stoppedWords(job)}</span>
                    {problem?.id === job.id && <span role="alert" className="block font-medium">{problem.why}</span>}
                  </span>
                  <span className="flex gap-1.5">
                    {job.kept && (
                      <Button size="sm" aria-label={`Finish ${job.label} for free`} onClick={() => void run(job, work.finish)} disabled={!!busy} aria-busy={busy === job.id || undefined}>
                        {busy === job.id && <Spinner />} Finish for free
                      </Button>
                    )}
                    <Button size="sm" aria-label={`Dismiss ${job.label}`} onClick={() => (job.kept ? setDropping(job) : void run(job, work.dismiss))} disabled={!!busy}>
                      Dismiss
                    </Button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {dropping && (
        <ConfirmDialog
          title="Throw away what was paid for?"
          detail={`${dropping.label} stopped part-way, and what was already bought for it is kept here. If you throw it away, asking for this again pays for all of it.`}
          confirmLabel="Throw away"
          onCancel={() => setDropping(null)}
          onConfirm={() => {
            const job = dropping;
            setDropping(null);
            void run(job, work.dismiss);
          }}
        />
      )}
    </section>
  );
}
