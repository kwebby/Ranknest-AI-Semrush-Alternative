"use client";

import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  Brain,
  BrainCircuit,
  Check,
  ChevronRight,
  Circle,
  CircleSlash,
  ClipboardCheck,
  Hourglass,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  Play,
  RotateCcw,
  ShieldCheck,
  ShieldQuestionMark,
  ShieldX,
  SlidersHorizontal,
  Square,
  X,
  type LucideIcon,
} from "lucide-react";
import { planProgress, SPEND_LABELS, type PlanStepState, type RunArtifact, type RunPlan, type RunStep } from "@/lib/ai/agent/protocol";
import { Mascot } from "@/components/ui/Mascot";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import { answerSources, type AnswerSource } from "./answerText";
import { ArtifactList } from "./Artifacts";
import { MessageAttachments } from "./AttachmentTray";
import { ChatAnswer, CopyButton, useReveal, useTextSpeed } from "./ChatAnswer";
import { savedAttachments } from "@/lib/ai/attachments/types";
import { savedPageContext } from "@/lib/ai/attachments/pageContext";
import { AssistantAvatar, ToolIcon } from "./avatars";
import { ChoiceCard } from "./ChoiceCard";
import { ConfirmCard } from "./ConfirmCard";
import {
  approvalOutcome,
  choiceOutcome,
  choiceSummary,
  confirmOutcome,
  elapsedMs,
  formatElapsed,
  isWorking,
  plainError,
  stepDetailText,
  type RunView,
} from "./runState";
import { QUIET, TEXT_BUTTON } from "./tone";
import { TOOLS_BY_NAME } from "./tools";
import type { ChatMessage, Reference } from "./types";

/**
 * The transcript. A reply reads in three layers:
 *
 *   while it works — the mascot thinking beside ONE live line ("Crawling 120 of 500 pages"),
 *     the elapsed time and Stop; a run that wants to spend stops at a confirm card right here
 *     (./ConfirmCard: what it costs, Approve or Skip — every spend, every time), and a tool that
 *     needs the user to choose first (a template, colours, a brand) or to approve a document
 *     (an outline before the piece is written) at a choice card (./ChoiceCard: Continue, or the
 *     card's own words, and Cancel);
 *   when it is done — "What I looked at (N)", collapsed: the step lines (label + what each found)
 *     with the model's narration inside, then the answer, then a card per deliverable;
 *   when it did not finish — what happened in plain words, and Try again / Run again.
 *
 * Gone on purpose: the tool cards with tiles, tables and source chips, and the raw reasoning
 * disclosure. The tools' numbers reach the user through the answer and the deliverables; the
 * transcript keeps each tool's one-line headline.
 *
 * The live line is not an aria-live region itself — a job's count changes every second, and a
 * screen reader would read every one. A separate polite region repeats it at most every few
 * seconds, and at once when the run needs an answer. With reduced motion the mascot holds still
 * (globals.css); the text is always there.
 */

/* ------------------------------------------------------------------ small hooks */

/** The current time, ticking every `ms` while `active` — for the elapsed counter only. */
function useNow(active: boolean, ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [active, ms]);
  return now;
}

/** `text`, but changing at most once per `gap` ms (the latest value wins); `urgent` skips the wait. */
function useAnnouncement(text: string, gap = 8000, urgent = false): string {
  const [said, setSaid] = useState(text);
  const last = useRef(0);
  useEffect(() => {
    if (text === said) return;
    const wait = urgent ? 0 : Math.max(0, last.current + gap - Date.now());
    const t = setTimeout(() => {
      last.current = Date.now();
      setSaid(text);
    }, wait);
    return () => clearTimeout(t);
  }, [text, said, gap, urgent]);
  return said;
}

/* ------------------------------------------------------------------ while it works */

function LiveRow({ view, onStop, canStop }: { view: RunView; onStop: () => void; canStop: boolean }) {
  const working = isWorking(view.status);
  const now = useNow(working);
  const ms = elapsedMs(view, now);
  const asking = view.confirms.some((c) => c.approved === null);
  const open = asking ? undefined : view.choices.find((c) => !c.settled);
  const choosing = !!open;
  // A card with a document to approve (an outline, a draft) waits for an approval, not a pick.
  const line = asking ? "Waiting for your answer" : open ? (open.choice.preview ? "Waiting for your approval" : "Waiting for your choice") : view.liveLine || "Working…";
  // The live line already names a waiting card ("Waiting for your choice: Set up your carousel").
  const announced = useAnnouncement(asking ? `Waiting for your answer: ${view.liveLine}` : choosing ? view.liveLine || line : line, 8000, asking || choosing);
  const pct = view.progress ? Math.round((view.progress.done / view.progress.total) * 100) : null;

  return (
    <div className="min-w-0">
      <div className="flex min-h-7 items-center gap-2.5 text-[13px] leading-5">
        <p className="min-w-0 truncate text-ink" title={line}>
          <SiteText untrusted>{line}</SiteText>
        </p>
        {ms != null && <span className="shrink-0 text-ink3 tabular-nums">{formatElapsed(ms)}</span>}
        {canStop && (
          <button type="button" onClick={onStop} className="rn-btn rn-btn-sm ml-auto">
            <Square aria-hidden /> Stop
          </button>
        )}
      </div>
      {pct != null && (
        <div
          role="progressbar"
          aria-label={line}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          className="mt-1 mb-0.5 h-1 w-full max-w-80 overflow-hidden rounded-full bg-line"
        >
          <div className="h-full rounded-full bg-acc transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
        </div>
      )}
      <span className="sr-only" aria-live="polite">
        {announced}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ when it is done */

const KIND_ICON: Record<RunStep["kind"], LucideIcon> = {
  tool: ListChecks,
  memory: Brain,
  wait: Hourglass,
  plan: ListChecks,
};

function StepIcon({ step }: { step: RunStep }) {
  const tool = step.kind === "tool" && step.tool ? TOOLS_BY_NAME[step.tool] : undefined;
  if (tool) return <ToolIcon name={tool.icon} className="size-4" aria-hidden />;
  const Icon = KIND_ICON[step.kind] ?? ListChecks;
  return <Icon className="size-4" aria-hidden />;
}

/** A line of the steps: a mark, what it was and found, and how long it took. */
function Line({ icon, aside, bad = false, children }: { icon: ReactNode; aside?: string; bad?: boolean; children: ReactNode }) {
  return (
    <li className="flex min-w-0 items-start gap-2.5 border-b border-line py-2 text-[13px] leading-5">
      <span className={`flex size-5 shrink-0 items-center justify-center ${bad ? "text-danger" : "text-ink2"}`}>{icon}</span>
      <span className="min-w-0 flex-1 text-ink2 [overflow-wrap:anywhere]">{children}</span>
      {aside && <span className="shrink-0 text-xs leading-5 text-ink3 tabular-nums">{aside}</span>}
    </li>
  );
}

/** How long a step took, when it says. Under a second says nothing. */
function stepTime(step: RunStep): string | undefined {
  const ms = step.endedAt && step.startedAt ? Date.parse(step.endedAt) - Date.parse(step.startedAt) : NaN;
  return ms >= 1000 ? formatElapsed(ms) : undefined;
}

function StepLine({ step }: { step: RunStep }) {
  const failed = step.status === "error";
  const detail = stepDetailText(step);
  return (
    <Line icon={<StepIcon step={step} />} aside={stepTime(step)} bad={failed}>
      <span className="font-medium text-ink">
        <SiteText untrusted>{step.label}</SiteText>
      </span>
      {detail && (
        <span>
          {" "}
          — <SiteText untrusted>{detail}</SiteText>
        </span>
      )}
      {failed && <span className="font-medium text-danger"> (failed)</span>}
      {step.status === "skipped" && <span className="text-ink3"> (skipped)</span>}
      {step.status === "running" && <span className="text-ink3"> (stopped here)</span>}
    </Line>
  );
}

/** Opens an in-app page in place, like every in-app link in a reply. A modifier click keeps the browser's meaning. */
function useInPlace(href: string) {
  const router = useRouter();
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    router.push(href);
  };
}

/**
 * What the run saved to the Brain, outside the collapsed transcript. Remembering is the one free
 * tool that writes something lasting, and a model can be talked into it by text it read — so the
 * user sees every save under the answer, with the way to the Brain to check or remove it.
 */
function BrainSaves({ steps }: { steps: RunStep[] }) {
  const open = useInPlace("/brain");
  const saves = steps.filter((s) => s.tool === "brain_remember" && s.status === "done" && /^saved\b/i.test(s.detail ?? ""));
  if (!saves.length) return null;
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Saved to your Brain">
      {saves.map((s) => (
        <li key={s.id} className="flex min-w-0 items-center gap-2.5 text-[13px] leading-5">
          <BrainCircuit className="size-4 shrink-0 text-acc-ink" aria-hidden />
          <span className="min-w-0 truncate text-ink2" title={s.detail}>
            {s.detail}
          </span>
          <a href="/brain" onClick={open} className={`shrink-0 ${TEXT_BUTTON}`}>
            Open Brain
          </a>
        </li>
      ))}
    </ul>
  );
}

const DISCLOSE =
  "inline-flex min-h-7 max-w-full cursor-pointer items-center gap-2 self-start rounded-md pr-1.5 text-left text-[13px] leading-5 text-ink2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
const CHEVRON = "size-3.5 shrink-0 transition-transform motion-reduce:transition-none";

/**
 * "What I looked at (N)", collapsed. Also shown (still collapsed) while the run works, once it has
 * looked at something: one quiet line the user can open to see the steps so far, instead of the
 * old cards stacking up. With nothing to look at, a finished reply still says how long it took.
 */
function Transcript({ view, live = false }: { view: RunView; live?: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const answered = view.confirms.filter((c) => c.approved !== null);
  const chosen = view.choices.filter((c) => c.settled);
  const n = view.steps.length;
  const ms = live ? null : elapsedMs(view);
  const took = ms != null && ms >= 1000 ? `Worked for ${formatElapsed(ms)}` : "";
  if (!n && !(view.narration && !live) && !answered.length && !chosen.length) {
    return live ? null : <p className="flex min-h-7 items-center text-[13px] leading-5 text-ink2">{took || "RanknestAI"}</p>;
  }
  return (
    <>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className={DISCLOSE}>
        <span className="truncate">{live ? `What I've looked at so far (${n})` : `What I looked at (${n})`}</span>
        {took && <span className="shrink-0 text-ink3">· {took}</span>}
        <ChevronRight className={`${CHEVRON} ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>
      {open && (
        <div id={id} className="flex flex-col gap-2 pt-1.5 pb-1">
          {view.narration && (
            <div className="text-ink2">
              <ChatAnswer text={view.narration} compact />
            </div>
          )}
          {(n > 0 || answered.length > 0 || chosen.length > 0) && (
            <ol className="border-t border-line" aria-label="Steps">
              {view.steps.map((step) => (
                <StepLine key={step.id} step={step} />
              ))}
              {/* A tool asks its choice before its spend, so the choice reads first. */}
              {chosen.map((item) => {
                // An approval reads as one line: what the user did with the document.
                const approval = approvalOutcome(item);
                const summary = !approval && item.values ? choiceSummary(item.choice, item.values) : "";
                return (
                  <Line key={item.choice.id} icon={approval ? <ClipboardCheck className="size-4" aria-hidden /> : <SlidersHorizontal className="size-4" aria-hidden />}>
                    {approval ? (
                      <>
                        <span className="font-medium text-ink">{approval.outcome}:</span> {approval.about}
                      </>
                    ) : (
                      <>
                        <span className="font-medium text-ink">{choiceOutcome(item)}</span> — {item.choice.title}
                      </>
                    )}
                    {summary && <span className={`block ${QUIET}`}>{summary}</span>}
                  </Line>
                );
              })}
              {answered.map((item) => (
                <Line key={item.confirm.id} icon={item.approved ? <ShieldCheck className="size-4" aria-hidden /> : <ShieldX className="size-4" aria-hidden />}>
                  <span className="font-medium text-ink">{confirmOutcome(item)}</span> — <SiteText untrusted>{item.confirm.title}</SiteText>
                </Line>
              ))}
            </ol>
          )}
        </div>
      )}
    </>
  );
}

/** How each plan step reads: its mark, its colour, and what a screen reader hears. */
const PLAN_MARK: Record<PlanStepState, { Icon: LucideIcon; tone: string; said: string; word: string }> = {
  done: { Icon: Check, tone: "text-acc-ink", said: "done", word: "Done" },
  running: { Icon: LoaderCircle, tone: "text-acc-ink", said: "in progress", word: "In progress" },
  skipped: { Icon: CircleSlash, tone: "text-ink3", said: "skipped", word: "Skipped" },
  error: { Icon: X, tone: "text-danger", said: "failed", word: "Failed" },
  todo: { Icon: Circle, tone: "text-ink3", said: "not done yet", word: "Not yet" },
};

/**
 * The plan the user approved (plan_steps), as a checklist that ticks as the matching steps finish
 * (protocol.ts planProgress — by tool name, in order, best effort). Open while the reply works and
 * when it did not finish (what is left matters then); a finished reply folds it to one line.
 */
export function PlanChecklist({ plan, view }: { plan: RunPlan; view: RunView }) {
  const states = planProgress(plan, view.steps, view.status);
  const done = states.filter((s) => s === "done").length;
  const finished = view.status === "done";
  const [open, setOpen] = useState(!finished);
  // Folded as the reply finishes: the answer is what matters then (one click opens it again).
  const wasFinished = useRef(finished);
  useEffect(() => {
    if (finished && !wasFinished.current) setOpen(false);
    wasFinished.current = finished;
  }, [finished]);
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col" data-plan>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className={DISCLOSE}>
        <ListChecks className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">
          Plan · {done} of {plan.steps.length} done
          {plan.estimate && <span className="text-ink3"> · {plan.estimate}</span>}
        </span>
        <ChevronRight className={`${CHEVRON} ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>
      {open && (
        <ol id={id} className="mt-1 border-t border-line" aria-label="Plan steps">
          {plan.steps.map((step, i) => {
            const mark = PLAN_MARK[states[i]];
            return (
              <li key={i} className="flex min-w-0 items-start gap-2.5 border-b border-line py-2 text-[13px] leading-5" data-plan-step={states[i]}>
                <span className={`flex size-5 shrink-0 items-center justify-center ${mark.tone}`}>
                  <mark.Icon className={`size-4 ${states[i] === "running" ? "animate-spin motion-reduce:animate-none" : ""}`} aria-hidden />
                </span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <span className={states[i] === "done" ? "text-ink2" : "font-medium text-ink"}>
                    {i + 1}. {step.title}
                  </span>
                  {step.spends !== "free" && <span className={QUIET}> — {SPEND_LABELS[step.spends]}, asked when it runs</span>}
                  <span className="sr-only"> ({mark.said})</span>
                </span>
                <span aria-hidden className="shrink-0 text-xs leading-5 text-ink3">
                  {mark.word}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** Why a reply has no (complete) answer, and the way back. */
function StatusNote({
  view,
  onRetry,
  onContinue,
  latest,
}: {
  view: RunView;
  onRetry: () => void;
  /** "Continue where it stopped" (an interrupted reply); without it the note offers Run again. */
  onContinue?: () => void;
  latest: boolean;
}) {
  const settings = useInPlace("/settings/keys");
  const empty = !view.answer.trim() && !view.artifacts.length;
  let tone: StatusTone = "off";
  let word = "Stopped";
  let text: string | null = null;
  let action = "Run again";
  if (view.status === "error") {
    tone = "bad";
    word = "Failed";
    text = plainError(view.error);
    action = "Try again";
  } else if (view.status === "interrupted") {
    word = "Interrupted";
    text = "The app was closed while I was working on this, so it stopped before finishing.";
    if (onContinue) action = "Continue where it stopped";
  } else if (view.status === "cancelled") {
    text = "You stopped this reply.";
  } else if (view.status === "done" && empty) {
    word = "Empty";
    text = "No answer came back.";
    action = "Try again";
  }
  if (!text) return null;
  const goOn = view.status === "interrupted" && onContinue;
  return (
    <div
      role={tone === "bad" ? "alert" : "status"}
      className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-2 border-y border-line py-2.5 text-[13px] leading-5 text-ink2"
    >
      <StatusMark tone={tone} className="text-ink">
        {word}
      </StatusMark>
      <span className="min-w-0 flex-[1_1_220px] [overflow-wrap:anywhere]">{text}</span>
      {latest && (
        <span className="flex flex-wrap items-center gap-1.5">
          {/* A model that isn't set up won't be fixed by trying again. */}
          {tone === "bad" && /\bSettings\b/.test(text) && (
            <a href="/settings/keys" onClick={settings} className="rn-btn rn-btn-quiet">
              Open Settings
            </a>
          )}
          <button type="button" onClick={goOn || onRetry} className="rn-btn">
            {goOn ? <Play aria-hidden /> : <RotateCcw aria-hidden />} {action}
          </button>
        </span>
      )}
    </div>
  );
}

/** The sites of an answer's first sources, overlapping, beside how many there are. */
function SourcesButton({ sources, open, controls, onClick }: { sources: AnswerSource[]; open: boolean; controls: string; onClick: () => void }) {
  const hosts = [...new Set(sources.map((s) => s.host))].slice(0, 3);
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} onClick={onClick} className="rn-btn rn-btn-quiet rn-btn-sm">
      <span aria-hidden className="flex pl-1">
        {hosts.map((host) => (
          <span key={host} className="-ml-1 inline-flex rounded-[5px] bg-panel ring-2 ring-panel">
            <SiteIcon site={host} size={16} untrusted />
          </span>
        ))}
      </span>
      {sources.length} {sources.length === 1 ? "source" : "sources"}
    </button>
  );
}

/** The pages an answer links to. Each opens outside the app, like the links in the answer. */
function SourceList({ id, sources }: { id: string; sources: AnswerSource[] }) {
  return (
    <ul id={id} aria-label="Sources" className="border-t border-line">
      {sources.map((s) => (
        <li key={s.href} className="border-b border-line">
          <a
            href={s.href}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex min-w-0 items-start gap-2.5 py-2.5 text-[13px] leading-[18px] focus-visible:outline-2 focus-visible:outline-acc"
          >
            <SiteIcon site={s.host} size={18} untrusted />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-ink [overflow-wrap:anywhere] group-hover:underline">{s.title}</span>
              <span className="line-clamp-2 text-xs text-ink2 [overflow-wrap:anywhere]">{s.href.replace(/^https?:\/\/(www\.)?/i, "")}</span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ messages */

/**
 * A run this window left is waiting for the user's answer in another chat (ChatRunProvider
 * `waitingElsewhere`): said where they are looking, with the way to that chat. A card left
 * unanswered is declined, or the tool does not go on, after ten minutes.
 */
export function WaitingElsewhereNotice({ title, onOpen, compact = false }: { title: string | null; onOpen: () => void; compact?: boolean }) {
  return (
    <div
      role="status"
      className={`flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line bg-sunk text-ink2 ${
        compact ? "px-3 py-2 text-xs leading-[18px]" : "min-h-11 py-1.5 pr-2.5 pl-4 text-[13px] leading-5"
      }`}
    >
      <ShieldQuestionMark className="size-4 shrink-0" aria-hidden />
      <span className="min-w-[190px] flex-1 [overflow-wrap:anywhere]">
        <span className="font-semibold text-ink">Another chat needs your answer</span>
        {title ? <> — “{title}”</> : null}. It waits ten minutes.
      </span>
      <button type="button" onClick={onOpen} className="rn-btn rn-btn-sm">
        Open that chat
      </button>
    </div>
  );
}

export function ReferenceChip({ reference }: { reference: Reference }) {
  const chip = "inline-flex h-7 max-w-[250px] items-center gap-1.5 rounded-lg border border-line2 px-2.5 text-xs text-ink";
  if (reference.type === "tool") {
    const def = TOOLS_BY_NAME[reference.name];
    return (
      <span className={chip}>
        <ToolIcon name={def?.icon ?? "Wrench"} className="size-3.5 shrink-0 text-ink2" aria-hidden />
        <span className="truncate">{reference.label}</span>
      </span>
    );
  }
  return (
    <span className={chip}>
      <MessageSquare className="size-3.5 shrink-0 text-ink2" aria-hidden />
      <span className="truncate">{reference.title}</span>
    </span>
  );
}

function AssistantMessage({
  msg,
  view,
  avatar,
  latest,
  canStop,
  busy,
  compact,
  scope,
  onStop,
  onConfirm,
  onChoose,
  onRetry,
  onContinue,
  onBeside,
}: {
  msg: ChatMessage;
  view: RunView;
  avatar: string;
  latest: boolean;
  canStop: boolean;
  busy: boolean;
  compact: boolean;
  scope?: string | null;
  onStop: () => void;
  onConfirm: (runId: string, confirmId: string, approve: boolean) => void;
  onChoose: (runId: string, choiceId: string, values: Record<string, string> | null) => void;
  onRetry: (msg: ChatMessage) => void;
  onContinue?: (msg: ChatMessage) => void;
  onBeside?: (artifact: RunArtifact) => void;
}) {
  const working = isWorking(view.status);
  const pending = view.confirms.filter((c) => c.approved === null);
  const open = view.choices.filter((c) => !c.settled);
  const pose = view.status === "error" ? "error" : "idle";
  const shown = useReveal(view.answer, useTextSpeed());
  const finished = !working && shown.done;
  const sources = useMemo(() => (finished ? answerSources(view.answer) : []), [finished, view.answer]);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const sourcesId = useId();
  const answered = view.answer.trim() !== "";

  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-run-status={view.status} data-chat-message data-last={latest || undefined}>
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="flex h-7 w-[22px] shrink-0 items-center justify-center">
          {working ? (
            // The one moving head on screen: the reply being worked on. Text says the same beside it.
            <Mascot size={22} state="thinking" decorative />
          ) : (
            <AssistantAvatar avatar={avatar} model={msg.model} size={22} state={pose} />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          {working && <LiveRow view={view} onStop={onStop} canStop={canStop} />}
          {view.plan && <PlanChecklist plan={view.plan} view={view} />}
          <Transcript view={view} live={working} />
        </div>
      </div>
      {working &&
        msg.runId &&
        pending.map((item) => (
          <ConfirmCard key={item.confirm.id} confirm={item.confirm} onAnswer={(approve) => onConfirm(msg.runId!, item.confirm.id, approve)} />
        ))}
      {working &&
        msg.runId &&
        open.map((item) => (
          <ChoiceCard
            key={item.choice.id}
            choice={item.choice}
            compact={compact}
            onSubmit={(values) => onChoose(msg.runId!, item.choice.id, values)}
            onCancel={() => onChoose(msg.runId!, item.choice.id, null)}
          />
        ))}
      {answered && <ChatAnswer text={shown.text} compact={compact} />}
      {!working && <BrainSaves steps={view.steps} />}
      <ArtifactList artifacts={view.artifacts} scope={scope} onBeside={onBeside} />
      {finished && (
        <StatusNote
          view={view}
          latest={latest}
          onRetry={() => onRetry(msg)}
          // Only a reply the server has (a run id) can be continued: it reads that saved turn.
          onContinue={onContinue && msg.runId ? () => onContinue(msg) : undefined}
        />
      )}
      {finished && answered && (
        <div className="chat-actions -mt-1 -ml-[7px] flex min-h-8 flex-wrap items-center gap-0.5">
          <CopyButton text={view.answer} label="Copy the answer" />
          <button
            type="button"
            disabled={busy}
            onClick={() => onRetry(msg)}
            aria-label="Try again"
            title={busy ? "Try again once the reply is done" : "Ask again. This answer stays here."}
            className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon"
          >
            <RotateCcw aria-hidden />
          </button>
          {sources.length > 0 && <SourcesButton sources={sources} open={sourcesOpen} controls={sourcesId} onClick={() => setSourcesOpen((o) => !o)} />}
        </div>
      )}
      {finished && sourcesOpen && sources.length > 0 && <SourceList id={sourcesId} sources={sources} />}
      {latest && <div data-end aria-hidden className="h-px shrink-0" />}
    </div>
  );
}

function UserMessage({ msg, compact }: { msg: ChatMessage; compact: boolean }) {
  // A message of files alone has no words to show.
  const words = msg.content.trim() !== "";
  return (
    <div className="flex flex-col items-end gap-1" data-chat-message>
      {msg.references && msg.references.length > 0 && (
        <div className="mb-1 flex flex-wrap justify-end gap-1.5">
          {msg.references.map((reference, i) => (
            <ReferenceChip key={i} reference={reference} />
          ))}
        </div>
      )}
      {/* The files and page the message carried (saved with the turn, so a reload keeps them). */}
      <MessageAttachments attachments={savedAttachments(msg.attachments)} pageContext={savedPageContext(msg.pageContext)} compact={compact} />
      {words && (
        <>
          <div
            data-bubble
            className={`bg-raise whitespace-pre-wrap text-ink [overflow-wrap:anywhere] ${
              compact
                ? "max-w-[85%] rounded-[12px_12px_4px_12px] px-3 py-2 text-[13px] leading-[19px]"
                : "max-w-[max(70%,260px)] rounded-[18px_18px_6px_18px] px-4 py-2.5 text-[15px] leading-6"
            }`}
          >
            {msg.content}
          </div>
          {!compact && (
            <div className="chat-actions">
              <CopyButton text={msg.content} label="Copy your message" />
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** A question and what came back for it. */
interface Turn {
  question: ChatMessage | null;
  replies: ChatMessage[];
}

function turnsOf(messages: readonly ChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const m of messages) {
    if (m.role === "user") turns.push({ question: m, replies: [] });
    else if (turns.length) turns[turns.length - 1].replies.push(m);
    else turns.push({ question: null, replies: [m] });
  }
  return turns;
}

export function MessageList({
  messages,
  avatar,
  viewOf,
  activeRunId,
  busy = !!activeRunId,
  fresh = false,
  onStop,
  onConfirm,
  onChoose,
  onRetry,
  onContinue,
  onBeside,
  compact = false,
  scope,
}: {
  messages: ChatMessage[];
  avatar: string;
  viewOf: (msg: ChatMessage) => RunView;
  /** The run this window follows — the only one Stop can reach. */
  activeRunId: string | null;
  /** A reply is starting or being worked on, so nothing can be asked again yet. */
  busy?: boolean;
  /** The last question was asked here: keep room under it, so it can sit near the top (./threadScroll). */
  fresh?: boolean;
  onStop: () => void;
  /** The user's Approve (true) or Skip (false) on a spend card; it covers that one card only. */
  onConfirm: (runId: string, confirmId: string, approve: boolean) => void;
  /** The user's picks on a choice card (one value per field), or null for Cancel. */
  onChoose: (runId: string, choiceId: string, values: Record<string, string> | null) => void;
  onRetry: (msg: ChatMessage) => void;
  /**
   * "Continue where it stopped" on the latest reply when the app closing cut it off — a new
   * run that picks up from the saved turn. Without it such a reply offers Run again.
   */
  onContinue?: (msg: ChatMessage) => void;
  /** Open something a reply made beside the conversation. Without it, its card only opens its page. */
  onBeside?: (artifact: RunArtifact) => void;
  /** The mini chat's tighter type. */
  compact?: boolean;
  /**
   * The Brain scope the conversation is filed in — where its deliverables were registered. Their
   * Download and Open look there, not in the header's property (they differ with "All properties").
   */
  scope?: string | null;
}) {
  const lastAssistantId = messages.findLast((m) => m.role === "assistant")?.id;
  const turns = turnsOf(messages);
  return (
    <div className={`flex flex-col ${compact ? "gap-5" : "gap-8"}`}>
      {turns.map((turn, i) => {
        const last = i === turns.length - 1;
        return (
          // By place, and replies by run: when the saved copy replaces what's on screen, its ids
          // change, and a reply drawn again from nothing would jump.
          <article
            key={i}
            data-turn
            aria-label={turn.question?.content.trim().slice(0, 120) || "Answer"}
            className={`flex min-w-0 flex-col ${compact ? "gap-3" : "gap-2.5"}`}
            style={last && fresh ? { minHeight: "calc(var(--chat-view, 0px) - 44px)" } : undefined}
          >
            {turn.question && <UserMessage msg={turn.question} compact={compact} />}
            {turn.replies.map((msg) => (
              <AssistantMessage
                key={msg.runId ?? msg.id}
                msg={msg}
                view={viewOf(msg)}
                avatar={avatar}
                latest={msg.id === lastAssistantId}
                canStop={!msg.runId || msg.runId === activeRunId}
                busy={busy}
                compact={compact}
                scope={scope}
                onStop={onStop}
                onConfirm={onConfirm}
                onChoose={onChoose}
                onRetry={onRetry}
                onContinue={onContinue}
                onBeside={onBeside}
              />
            ))}
          </article>
        );
      })}
    </div>
  );
}
