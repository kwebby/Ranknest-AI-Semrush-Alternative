"use client";

/**
 * The planner's details panel: what is planned for a day, with the one action that closes the
 * loop (marking it published), or what the study says about an hour.
 *
 * Publishing writes the post into the same brain the generator retrieves from. A post the user
 * actually sent is the strongest voice signal there is — stronger than anything scraped,
 * because they chose every word — so this is where the tool gets better over time rather than
 * just circulating its own back catalogue.
 *
 * "Mark all" exists because closing a day one post at a time is the kind of chore people quietly
 * stop doing, and then the loop never runs at all.
 *
 * X Master never posts. "Open X" hands the words to X, where the user posts them.
 */

import { useEffect, useRef, useState } from "react";
import { CheckCheck, ExternalLink, PenLine, Undo2 } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { StatusMark } from "@/components/v2/StatusMark";
import type { XDraft } from "@/lib/x/types";
import { clock, dayDate, signed, slotOf, type LocalHour } from "./logic";
import { draftItem } from "./rowItems";
import { send } from "./send";
import { Button, Facts, InspectorHead, InspectorSection, Notice, Spinner } from "./ui";
import { XPostPreview, type XPreviewAuthor } from "./XPostPreview";

export const longDay = (day: string): string =>
  dayDate(day).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

export function DayDetails({
  drafts,
  day,
  property,
  author,
  onClose,
  onEdit,
  onPlan,
  onChanged,
  publishing = [],
}: {
  /** Everything on the calendar that day — usually one, sometimes a few. */
  drafts: XDraft[];
  day: string;
  property: string;
  author: XPreviewAuthor;
  onClose: () => void;
  onEdit: (d: XDraft) => void;
  /** Write another post for this day. */
  onPlan: () => void;
  onChanged: () => void;
  /** Drafts that are already being marked published, from here or another window. */
  publishing?: readonly string[];
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const running = useRef(false);
  // "Mark all" sits below every draft, and the message above them.
  const noteBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (note) noteBox.current?.scrollIntoView({ block: "nearest" });
  }, [note]);

  async function mark(ids: string[], published: boolean, key: string) {
    // Publishing pays for indexing, so two quick presses mustn't do it twice.
    if (running.current) return;
    running.current = true;
    setBusy(key);
    setNote(null);
    const r = await send<{ published?: number; unpublished?: number; indexed?: number; missed?: number; note?: string | null; stopped?: boolean; message?: string }>(
      "POST", "/api/x/publish", { property, ids, published },
    );
    if (r.ok && r.data.stopped) setNote({ text: r.data.message ?? "Some of these weren't marked published.", bad: true });
    else if (r.ok) {
      const j = r.data;
      const changed = published
        ? `Marked ${j.published} published${j.indexed ? ` and indexed ${j.indexed} into your brain` : ""}.${j.note ? ` ${j.note}` : ""}`
        : `Moved ${j.unpublished} back to draft.`;
      const missed = j.missed ? ` ${j.missed} couldn't be changed, because ${j.missed === 1 ? "it isn't" : "they aren't"} there any more.` : "";
      setNote({ text: changed + missed, bad: !!missed });
    } else setNote({ text: r.reason, bad: true });
    running.current = false;
    setBusy(null);
    // Either way, what's on screen becomes what's really saved.
    onChanged();
  }

  const unpublished = drafts.filter((d) => d.status !== "posted");
  const going = (id: string) => busy === id || publishing.includes(id);

  return (
    <>
      <InspectorHead kicker="Planned day" title={longDay(day)} onClose={onClose} />
      <InspectorSection>
        <p className="text-ink2">
          {drafts.length} item{drafts.length === 1 ? "" : "s"} planned
        </p>
        {note && (
          <div ref={noteBox} className="scroll-my-3">
            <Notice tone={note.bad ? "bad" : undefined}>{note.text}</Notice>
          </div>
        )}
      </InspectorSection>

      {drafts.map((d) => {
        const text = d.tweets.map((t) => t.text).filter(Boolean).join("\n\n") || d.title || "";
        const posted = d.status === "posted";
        const at = slotOf(d);
        return (
          <InspectorSection key={d.id}>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">
                <span className="text-ink3">#{d.seq}</span> {d.title || "Untitled"}
              </span>
              <StatusMark tone={posted ? "ok" : "off"}>{posted ? "Published" : "Planned"}</StatusMark>
            </div>
            <div className="flex items-center gap-2">
              <span className="rn-tag">{d.kind}</span>
              {at && (
                <span className="text-ink2 tabular-nums">
                  {new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                </span>
              )}
            </div>

            <XPostPreview className="rounded-md bg-raise p-2.5" author={author} draft={!posted} text={text || "Empty draft."} counts="words" />

            {posted ? (
              <Button onClick={() => void mark([d.id], false, d.id)} disabled={!!busy}>
                {busy === d.id ? <Spinner /> : <Undo2 aria-hidden />}
                Not published
              </Button>
            ) : (
              <Button
                variant={unpublished.length > 1 ? "ghost" : "primary"}
                onClick={() => void mark([d.id], true, d.id)}
                disabled={!!busy || going(d.id) || !text}
                aria-busy={going(d.id) || undefined}
              >
                {going(d.id) ? <Spinner /> : <CheckCheck aria-hidden />}
                Published?
              </Button>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button onClick={() => onEdit(d)}>
                <PenLine aria-hidden /> Edit
              </Button>
              <Button
                onClick={() => window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}`, "_blank", "noreferrer")}
                disabled={!text}
              >
                <ExternalLink aria-hidden /> Open X
              </Button>
            </div>
            <RowActions item={() => draftItem(d)} alwaysVisible className="-ml-1.5" />
          </InspectorSection>
        );
      })}

      <InspectorSection>
        {unpublished.length > 1 && (
          <Button
            className="h-auto min-h-8 py-1.5 whitespace-normal"
            variant="primary"
            onClick={() => void mark(unpublished.map((d) => d.id), true, "all")}
            disabled={!!busy || unpublished.some((d) => publishing.includes(d.id))}
          >
            {busy === "all" ? <Spinner /> : <CheckCheck aria-hidden />}
            Mark all {unpublished.length} published and index them
          </Button>
        )}
        <Button onClick={onPlan}>{drafts.length ? "Plan another post" : "Plan a post"}</Button>
        <p className="text-[11px] leading-4 text-ink2">
          Marking something published indexes it into your brain, so future drafts are written
          from what you actually posted.
        </p>
      </InspectorSection>
    </>
  );
}

/** One hour in the study. On an empty slot it also offers to write for that time. */
export function HourDetails({ day, hour, stat, onClose, onPlan }: { day?: string; hour: number; stat: LocalHour | undefined; onClose: () => void; onPlan?: () => void }) {
  return (
    <>
      <InspectorHead kicker={day ? "Empty slot" : "Hour"} title={day ? `${longDay(day)}, ${clock(hour)}` : clock(hour)} onClose={onClose} />
      <InspectorSection title="This hour in the corpus">
        {stat ? (
          <>
            <Facts
              rows={[
                ["Lift", signed(stat.lift)],
                ["Median likes", stat.medianLikes?.toLocaleString() ?? "Not measured"],
                ["Posts measured", stat.n?.toLocaleString() ?? "Not measured"],
              ]}
            />
            <p className="text-[11px] leading-4 text-ink2">
              Measured among posts that already performed, so it compares hours. It doesn&apos;t predict a post.
            </p>
          </>
        ) : (
          <p className="text-ink2">Not measured.</p>
        )}
      </InspectorSection>
      {onPlan && (
        <InspectorSection title="Plan a post">
          <Button variant="primary" onClick={onPlan}>
            <PenLine aria-hidden /> Write for this time
          </Button>
          <p className="text-[11px] leading-4 text-ink2">
            The composer opens with this time set. Nothing goes on the calendar until you save.
          </p>
        </InspectorSection>
      )}
    </>
  );
}
