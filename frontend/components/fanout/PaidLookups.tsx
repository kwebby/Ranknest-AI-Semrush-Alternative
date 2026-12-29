"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, Copy, LoaderCircle, RefreshCw, Save, Trash2 } from "lucide-react";
import { copyText } from "@/components/actions/RowActions";
import { linkCls } from "@/components/aivis/track/ui";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { StatusMark } from "@/components/v2/StatusMark";
import { usd } from "@/lib/dataforseo/prices";
import { answerPlain } from "@/lib/geo/fanout/history";
import { ENGINE_LABEL, noSearchesText } from "@/lib/geo/fanout/model";
import type { FanoutEngine } from "@/lib/geo/fanout/types";
import { keywordHref } from "./KeywordBox";
import { closeNote, discardWaiting, onlyHere, refreshWaiting, saveWaiting, useLookups, waitingText, type PaidLookup, type Waiting } from "./lookups";
import { EngineChip, Problem, SearchText } from "./ui";

export const paidBox = "flex flex-col items-start gap-2 rounded-lg border bg-panel px-4 py-3 text-xs text-ink";
const named = (engines: readonly FanoutEngine[]) => engines.map((e) => ENGINE_LABEL[e]).join(", ");

/** The Copy button for paid work, and whether it worked. Copying never takes anything away. */
export function CopyPaid({ text, disabled = false }: { text: () => string; disabled?: boolean }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      <button type="button" onClick={() => void copyText(text()).then(setCopied)} disabled={disabled} className="rn-btn">
        <Copy aria-hidden /> Copy
      </button>
      <span role="status" className="order-last text-ink2">
        {copied === true ? "Copied. It stays here until you save it or discard it." : copied === false ? "Couldn't copy it. Open the text and select it instead." : ""}
      </span>
    </>
  );
}

/** Text from an AI, closed until it's asked for. Always plain text. */
export function PaidText({ title, children }: { title: string; children: string }) {
  return (
    <details className="group mt-1 w-full min-w-0">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown aria-hidden className="size-3.5 text-ink3 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <p className="mt-1 max-h-60 max-w-[90ch] overflow-y-auto leading-[18px] whitespace-pre-line text-ink2 select-text [overflow-wrap:anywhere]">
        <SearchText>{children}</SearchText>
      </p>
    </details>
  );
}

/** Where paid work is kept until somebody saves or discards it, and whether closing the app would lose it. */
export const keptWhere = (safe: boolean): string =>
  safe
    ? "It's kept on this computer, even if the app restarts, until you save it or discard it. Both are free."
    : "It may not be on this computer's disk, so reloading or closing the app could lose it. Copy it now, or save it. Both are free.";

/**
 * Paid lookups that need attention (./lookups), on every Query Fan-Out page. This property's are shown in
 * full. Another property's are only named: they're saved under the one they were bought for, so that's
 * where their buttons are. `panelFor` is the keyword whose own panel already says that it's running.
 */
export function PaidLookups({ property, site, panelFor }: { property: string; site: string; panelFor?: string }) {
  const all = useLookups();
  const [asked, setAsked] = useState<string | null>(null);
  // Free, and it only reads: what's still waiting from before, even from before a restart.
  useEffect(() => {
    void refreshWaiting(property, site);
  }, [property, site]);

  const notes = all.lookups.filter((l) => l.property === property && !(l.state === "running" && l.key === panelFor));
  // One that's running in this window already says so.
  const mine = all.lookups.filter((l) => l.state === "running" && l.property === property).map((l) => l.keyword);
  const waiting = all.waiting.filter((w) => w.property === property && !(w.state === "running" && mine.includes(w.keyword)));
  const elsewhere = [...all.waiting.filter((w) => w.property !== property && w.state === "waiting"), ...all.lookups.filter((l) => l.property !== property && l.state === "running")];
  const unchecked = !!property && all.unchecked.includes(property);
  const discarding = waiting.find((w) => w.runId === asked && w.state === "waiting" && !w.busy);
  if (!notes.length && !waiting.length && !elsewhere.length && !unchecked) return null;

  return (
    <section aria-label="Paid lookups" className="flex flex-col gap-3">
      {unchecked && (
        <Problem onRetry={() => void refreshWaiting(property, site)}>{"RanknestAI couldn't check whether any paid answers are waiting to be saved. If there are, they're still kept."}</Problem>
      )}
      {waiting.map((w) =>
        w.state === "running" ? (
          <RunningElsewhere key={w.runId} onCheck={() => void refreshWaiting(property, site)}>
            The lookup of “<SearchText>{w.keyword}</SearchText>”
          </RunningElsewhere>
        ) : (
          <WaitingLookup key={w.runId} waiting={w} onDiscard={() => setAsked(w.runId)} />
        ),
      )}
      {notes.map((l) => (
        <Note key={l.id} lookup={l} />
      ))}
      {elsewhere.length > 0 && (
        <div className={`${paidBox} border-line`}>
          <StatusMark tone="mid" wrap>
            {"For another property: "}
            {elsewhere.map((l, i) => (
              <span key={"runId" in l && l.runId ? l.runId : i}>
                {i > 0 && ", "}“<SearchText>{l.keyword}</SearchText>” on <SearchText>{l.site || l.property}</SearchText>
                {l.state === "running" ? " (still running)" : " (paid answers waiting)"}
              </span>
            ))}
            {". Switch to that property to see them."}
          </StatusMark>
        </div>
      )}
      {discarding && <DiscardLookup waiting={discarding} onClose={() => setAsked(null)} />}
    </section>
  );
}

/** Paid work that's running where this page can't see it: in another window, or since before a reload. */
export function RunningElsewhere({ children, onCheck }: { children: ReactNode; onCheck: () => void }) {
  return (
    <div role="status" className={`${paidBox} border-acc`}>
      <p>
        <LoaderCircle aria-hidden className="mr-1.5 inline size-3.5 text-acc-ink motion-safe:animate-spin" />
        {children}
        {" is still running. It was started in another window, or before this page was opened again. Asking for exactly the same thing joins it, and you won't be charged twice."}
      </p>
      <button type="button" onClick={onCheck} className="rn-btn rn-btn-sm">
        <RefreshCw aria-hidden /> Check again
      </button>
    </div>
  );
}

function DiscardLookup({ waiting: w, onClose }: { waiting: Waiting; onClose: () => void }) {
  const answers = w.answers.map((a) => a.engine);
  const unreadable = w.unreadable.map((r) => r.engine);
  const site = w.site || w.property;
  const alsoLost = [unreadable.length ? `the reply from ${named(unreadable)} that couldn't be read` : "", w.cutOff.length ? `the record that ${named(w.cutOff)} may have been charged` : ""].filter(Boolean).join(", and ");
  return (
    <ConfirmDialog
      title={answers.length ? (answers.length === 1 ? "Discard this paid answer?" : "Discard these paid answers?") : "Discard this lookup's record?"}
      confirmLabel="Discard"
      detail={
        answers.length
          ? `${named(answers)}, for “${w.keyword}” on ${site}: the answer and its searches. They are not saved anywhere else, so this can't be undone. They cost ${usd(w.cost)}, and getting them again would cost a new lookup.${alsoLost ? ` This also discards ${alsoLost}.` : ""}`
          : `For “${w.keyword}” on ${site}, this discards ${alsoLost || "this lookup's record"}. It can't be undone. After this, the same lookup can be asked for again, and it would be paid for in full.`
      }
      onConfirm={() => {
        void discardWaiting(w.runId);
        onClose();
      }}
      onCancel={onClose}
    />
  );
}

/** Answers that were paid for and aren't saved, or engines that were asked when the app stopped. */
function WaitingLookup({ waiting: w, onDiscard }: { waiting: Waiting; onDiscard: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const has = w.answers.length > 0;

  return (
    <div ref={box} role="alert" className={`${paidBox} border-bad`}>
      <p className="font-medium">
        {has
          ? `${named(w.answers.map((a) => a.engine))}: the answer came back and was paid for (${usd(w.cost)}), but it could not be saved on this computer.`
          : w.unreadable.length
            ? `${named(w.unreadable.map((r) => r.engine))}: a reply came back, and may have been paid for, but it couldn't be read as an answer.`
            : "The app stopped in the middle of a paid lookup."}
      </p>
      <p className="max-w-[110ch] leading-[18px] text-ink2">
        For “<SearchText>{w.keyword}</SearchText>
        {`” on ${w.site || w.property}. `}
        {has || w.unreadable.length ? keptWhere(!onlyHere(w)) : ""}
        {has && w.unreadable.length > 0 && ` ${named(w.unreadable.map((r) => r.engine))} also sent a reply that couldn't be read as an answer. It's kept below, and may have been paid for.`}
        {w.cutOff.length > 0 &&
          `${has || w.unreadable.length ? " " : ""}${named(w.cutOff)} ${w.cutOff.length === 1 ? "was" : "were"} asked, but the app stopped before the answer came back. It may have been charged. ${
            // The same engines are the same lookup, which can't be asked for while this one is waiting.
            w.cutOff.length === w.engines.length ? "To ask again, discard this first, then go to the keyword's page" : `To get it, ask for ${w.cutOff.length === 1 ? "that engine" : "those engines"} alone on the keyword's page`
          }: you'll see the price first.`}
        {w.saved.length > 0 && ` ${named(w.saved)} ${w.saved.length === 1 ? "is" : "are"} saved already.`}
      </p>
      {w.answers.map((a) => (
        <div key={a.id} className="w-full min-w-0">
          <p className="font-medium">
            <EngineChip engine={a.engine} />
          </p>
          {a.fanOut.length ? (
            <ul className="mt-1 list-disc pl-4 [overflow-wrap:anywhere]">
              {a.fanOut.map((q) => (
                <li key={q}>
                  <SearchText>{q}</SearchText>
                </li>
              ))}
            </ul>
          ) : (
            <p>{noSearchesText(a.engine)}</p>
          )}
          {a.text && <PaidText title="The answer">{answerPlain(a.text)}</PaidText>}
        </div>
      ))}
      {w.unreadable.map((r) => (
        <PaidText key={r.engine} title={`${ENGINE_LABEL[r.engine]}'s reply, as it came`}>
          {r.reply}
        </PaidText>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        {(has || (w.saved.length > 0 && !w.unreadable.length)) && (
          <button type="button" onClick={() => void saveWaiting(w.runId)} disabled={!!w.busy} aria-busy={w.busy === "save" || undefined} className="rn-btn rn-btn-pri">
            {w.busy === "save" ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Save aria-hidden />}
            {w.busy === "save" ? "Saving…" : has ? "Save again" : "Save what came back"}
          </button>
        )}
        {(has || w.unreadable.length > 0) && <CopyPaid text={() => waitingText(w)} />}
        <Link href={keywordHref(w.keyword, w.saved.length ? w.runId : null)} className="rn-btn">
          {w.saved.length ? "Open what was saved" : "Open the keyword"}
        </Link>
        <button type="button" onClick={onDiscard} disabled={!!w.busy} className="rn-btn rn-btn-quiet">
          <Trash2 aria-hidden /> Discard
        </button>
      </div>
      {w.error && <p className="font-medium text-danger">{w.error}</p>}
    </div>
  );
}

/** A lookup that's running in this window, or has ended with nothing left that could be lost. */
function Note({ lookup: l }: { lookup: PaidLookup }) {
  const keyword = (
    <>
      “<SearchText>{l.keyword}</SearchText>”
    </>
  );
  if (l.state === "running")
    return (
      <div role="status" className={`${paidBox} border-acc`}>
        <p>
          <LoaderCircle aria-hidden className="mr-1.5 inline size-3.5 text-acc-ink motion-safe:animate-spin" />
          {`Asking ${l.engines.length} engine${l.engines.length === 1 ? "" : "s"} for `}
          {keyword}
          {". A web-searching answer can take up to two minutes. You can close the panel or open another page: the answers are kept when they come back."}
        </p>
      </div>
    );
  const failed = l.state === "failed";
  return (
    <div role={failed ? "alert" : "status"} className={`${paidBox} ${failed ? "border-bad" : "border-line"}`}>
      <StatusMark tone={failed ? "bad" : "ok"} wrap>
        {l.state === "saved" ? "The paid answers for " : "The lookup of "}
        {keyword}
        {l.state === "saved"
          ? " are saved now, with its other lookups."
          : l.state === "joined"
            ? " was already running, or had just finished, so that one was opened. You weren't charged again."
            : l.state === "done"
              ? " is finished and saved."
              : ` failed: ${l.error}`}
      </StatusMark>
      <div className="flex flex-wrap items-center gap-3">
        {!failed && (
          <Link href={keywordHref(l.keyword, l.runId)} className={linkCls} onClick={() => closeNote(l.id)}>
            Open it
          </Link>
        )}
        <button type="button" onClick={() => closeNote(l.id)} className="rn-btn rn-btn-sm">
          Close
        </button>
      </div>
    </div>
  );
}
