"use client";

/**
 * Removes one post, or one person, from everything this copy keeps (lib/x/removal). What's deleted on X has
 * to be deleted here too, and anyone can ask to be taken out. It's for every profile here, not only this one.
 */

import { useEffect, useRef, useState } from "react";
import { FileText, UserX } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import type { RemovedItem, RemovedKind } from "@/lib/x/removed";
import { scrubber } from "@/lib/x/scrub";
import { cleanThreads } from "./chatThreads";
import { read, send } from "./send";
import { Button, Card, CardHead, ConfirmDialog, Field, inputClass, Notice, Spinner, timeAgo } from "./ui";
import { useDelete } from "./useDelete";

const KINDS = [{ value: "post", label: "A post" }, { value: "person", label: "A person" }] as const;

/** What a conversation that's only in this window has to lose. */
function takeOutHere(items: RemovedItem[]): void {
  const of = (kind: RemovedKind): string[] => items.filter((i) => i.kind === kind).map((i) => i.ref);
  const people = of("person");
  cleanThreads(
    scrubber({
      ids: new Set(of("post")), handles: new Set(people),
      userIds: new Set(items.flatMap((i) => (i.kind === "person" && i.userId ? [i.userId] : []))), texts: [],
    }).clean,
  );
}

const nameOf = (i: RemovedItem): string => (i.kind === "post" ? `Post ${i.ref}` : i.ref === i.userId ? `Account ${i.ref}` : `@${i.ref}`);

export function RemoveFromX() {
  const [kind, setKind] = useState<RemovedKind>("post");
  const [what, setWhat] = useState("");
  const [items, setItems] = useState<RemovedItem[] | null>(null);
  const [unread, setUnread] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [allowing, setAllowing] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void read<{ items: RemovedItem[] }>("/api/x/removed").then((r) => {
      if (r) setItems(r.items);
      else setUnread(true);
    });
  }, []);

  const removal = useDelete<{ kind: RemovedKind; what: string }>(async (item) => {
    const r = await send<{ removed: string[]; items: RemovedItem[] }>("POST", "/api/x/removed", item);
    if (!r.ok) return r.reason;
    setItems(r.data.items);
    setUnread(false);
    takeOutHere(r.data.items);
    setWhat("");
    const list = r.data.removed;
    const which = item.kind === "post" ? "That post" : "That person";
    setDone(
      list.length
        ? `Removed: ${list.join(", ")}. ${which} won't be read from X again.`
        : `Nothing kept here had ${item.kind === "post" ? "that post" : "that person"}. ${which} won't be read from X from now on.`,
    );
    return null;
  });

  const ask = () => {
    if (!what.trim()) return field.current?.focus();
    setDone(null);
    setProblem(null);
    removal.ask({ kind, what: what.trim() });
  };

  const allow = async (item: RemovedItem) => {
    setAllowing(`${item.kind} ${item.ref}`);
    setProblem(null);
    setDone(null);
    const r = await send<{ items: RemovedItem[] }>("DELETE", "/api/x/removed", { kind: item.kind, ref: item.ref });
    setAllowing(null);
    if (!r.ok) return setProblem(r.reason);
    setItems(r.data.items);
    setDone(`${nameOf(item)} can be read from X again. What was removed doesn't come back by itself.`);
  };

  return (
    <>
      <Card as="section" padded={false} aria-labelledby="xs-remove">
        <CardHead id="xs-remove" title="Remove a post or person" />
        <div className="flex flex-col gap-4 p-4">
          <p className="max-w-[90ch] leading-[18px] text-ink2">
            For a post that was deleted on X, or someone who asks to be taken out. It goes from every profile here: the index,
            ideas, trackers, chats, Trends, the Brain, sources quoted in drafts, and answers you paid for. It works right away,
            without Save settings.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <Segmented label="What to remove" options={KINDS} value={kind} onChange={(next) => { setKind(next); setWhat(""); }} />
            <Field label={kind === "post" ? "Link to the post, or its id" : "@handle, link to the profile, or account id"} className="min-w-0 flex-[1_1_260px]">
              <input
                ref={field}
                value={what}
                onChange={(e) => setWhat(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && ask()}
                placeholder={kind === "post" ? "https://x.com/samrivera/status/1234567890" : "@samrivera"}
                className={inputClass}
              />
            </Field>
            <Button onClick={ask}>
              {kind === "post" ? <FileText aria-hidden /> : <UserX aria-hidden />} Remove
            </Button>
          </div>
          {done && <Notice>{done}</Notice>}
          {problem && <Notice tone="bad">{problem}</Notice>}
          <p className="max-w-[90ch] text-[11px] leading-4 text-ink2">
            Your own drafts stay as you wrote them. Backups you made earlier, files you exported and files in your Library
            aren&apos;t changed, so delete those yourself if they have it.
          </p>
        </div>
        {(unread || !!items?.length) && (
          <div className="border-t border-line">
            <h3 className="px-4 pt-3 pb-1 text-xs font-semibold">Not read from X any more</h3>
            {unread ? (
              <p className="px-4 pb-3 text-ink2">This list couldn&apos;t be read. Open this page again to try once more.</p>
            ) : (
              <ul className="divide-y divide-line">
                {items!.map((i) => (
                  <li key={`${i.kind} ${i.ref}`} className="flex items-center gap-3 px-4 py-2">
                    {i.kind === "post" ? <FileText className="size-3.5 shrink-0 text-ink2" aria-hidden /> : <UserX className="size-3.5 shrink-0 text-ink2" aria-hidden />}
                    <span className="min-w-0 flex-1 truncate">{nameOf(i)}</span>
                    <span className="shrink-0 text-[11px] text-ink2">{timeAgo(i.at)}</span>
                    <Button size="sm" variant="quiet" onClick={() => void allow(i)} disabled={allowing !== null}>
                      {allowing === `${i.kind} ${i.ref}` && <Spinner />} Allow again
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>

      {removal.item && (
        <ConfirmDialog
          title={removal.item.kind === "post" ? "Remove this post?" : "Remove this person?"}
          detail={
            <>
              <span className="[overflow-wrap:anywhere]">{removal.item.what}</span>
              {removal.item.kind === "post"
                ? " goes from everything kept here, with what quotes it."
                : " goes from everything kept here, with every post of theirs, their tracker and what quotes them."}
              {" "}This can&apos;t be undone.
            </>
          }
          confirmLabel="Remove"
          busy={removal.busy}
          onCancel={removal.cancel}
          onConfirm={() => void removal.confirm()}
        >
          {removal.problem && <Notice tone="bad">{removal.problem}</Notice>}
        </ConfirmDialog>
      )}
    </>
  );
}
