"use client";

import { useEffect, useState } from "react";
import { Check, LoaderCircle, Search } from "lucide-react";
import { Dialog, FOCUS, Notice, Picture, frame } from "@/components/carousels/parts";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { pictureUrl } from "@/lib/pictures/url";
import type { ThumbCandidate } from "@/lib/thumbs/types";

/**
 * "Fetch top-performing videos" — search a topic, MULTISELECT thumbnails, add them all
 * as templates. Mirrors the carousel inspiration flow, with real multiselect because
 * seeding a library one item at a time is the wrong shape for this job.
 *
 * The search is a paid DataForSEO call, so it fires only on submit — never on open.
 */
export function DiscoverThumbs({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: (count: number) => void;
}) {
  const [q, setQ] = useState("");
  const [candidates, setCandidates] = useState<ThumbCandidate[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [searching, setSearching] = useState(false);
  /** The topic whose price question is open. */
  const [asking, setAsking] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // The component stays mounted and is gated by `open`, so without this it reopens
  // showing the previous topic's results with the old selection still ticked.
  useEffect(() => {
    if (!open) {
      setCandidates([]);
      setPicked(new Set());
      setNote(null);
      setQ("");
    }
  }, [open]);

  if (!open) return null;

  /** A search is paid for, so its price is asked first, every time. */
  const search = () => {
    if (!q.trim() || searching) return;
    setAsking(q.trim());
  };

  const searchNow = async (topic: string) => {
    setSearching(true);
    setNote(null);
    setPicked(new Set());
    try {
      const json = await fetch(`/api/thumbs/discover?q=${encodeURIComponent(topic)}&approved=1`, {
        cache: "no-store",
      }).then((r) => r.json());
      setCandidates(json?.candidates ?? []);
      if (json?.note) setNote(json.note);
      if (json?.error) setNote(String(json.error));
    } catch {
      setNote("Couldn't search YouTube.");
    } finally {
      setSearching(false);
    }
  };

  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const addPicked = async () => {
    const chosen = candidates.filter((c) => picked.has(c.videoId));
    if (!chosen.length || saving) return;
    setSaving(true);
    setNote(null);
    try {
      const json = await fetch("/api/thumbs/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidates: chosen, topic: q.trim() }),
      }).then((r) => r.json());
      const count = json?.savedCount ?? 0;
      // Partial success is normal — a video can have no fetchable thumbnail variant.
      if (json?.failed?.length) {
        setNote(`Added ${count}. ${json.failed.length} couldn't be fetched.`);
      }
      onAdded(count);
      if (!json?.failed?.length) onClose();
    } catch {
      setNote("Couldn't save those templates.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Dialog
      wide
      title={
        <span className="flex items-center gap-2">
          <span aria-hidden className="flex">
            <BrandIcon name="youtube" size={16} showTitle={false} />
          </span>
          Find thumbnails to use as templates
        </span>
      }
      note="Most-viewed videos for a topic. Pick as many as you like — the images are copied into your library."
      onClose={onClose}
      footer={
        <>
          <span aria-live="polite" className="text-ink2 tabular-nums">
            {picked.size} selected
          </span>
          <button type="button" onClick={() => setPicked(new Set(candidates.map((c) => c.videoId)))} disabled={!candidates.length} className="rn-btn rn-btn-quiet">
            Select all
          </button>
          {picked.size > 0 && (
            <button type="button" onClick={() => setPicked(new Set())} className="rn-btn rn-btn-quiet">
              Clear
            </button>
          )}
          <button type="button" onClick={() => void addPicked()} disabled={!picked.size || saving} className="rn-btn rn-btn-pri ml-auto">
            {saving && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
            {saving ? "Adding…" : picked.size ? `Add ${picked.size} to library` : "Add to library"}
          </button>
        </>
      }
    >
      <div className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-3">
        <label className="relative block flex-1">
          <span className="sr-only">A topic or niche</span>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void search()}
            placeholder="A topic or niche — “beginner home workouts”, “react tutorial”"
            className="rn-in pl-8"
          />
        </label>
        <button type="button" onClick={() => void search()} disabled={searching || !q.trim()} className="rn-btn">
          {searching && <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {searching ? "Searching…" : "Search"}
        </button>
      </div>

      {note && (
        <div className="shrink-0 px-4 pb-3">
          <Notice role="alert">{note}</Notice>
        </div>
      )}

      <div className="min-h-40 flex-1 overflow-y-auto border-t border-line p-4">
        {searching && candidates.length === 0 ? (
          <p role="status" className="flex items-center justify-center gap-2 py-12 text-ink2">
            <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Searching YouTube…
          </p>
        ) : candidates.length === 0 ? (
          <p className="py-12 text-center text-ink2">Search a topic to see the thumbnails that are working in it.</p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
            {candidates.map((c) => {
              const active = picked.has(c.videoId);
              return (
                <li key={c.videoId}>
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggle(c.videoId)}
                    className={`flex w-full cursor-pointer flex-col gap-1.5 rounded-sm text-left ${FOCUS}`}
                  >
                    <span className={`relative block w-full ${frame(active)}`}>
                      {/* A real video's picture. It comes through this app, so YouTube isn't told. */}
                      <Picture src={pictureUrl(c.thumbnail)} className="block aspect-video w-full object-cover" />
                      {active && (
                        <span aria-hidden className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full bg-acc text-on-acc">
                          <Check className="size-3.5" />
                        </span>
                      )}
                      {c.duration && <span className="absolute right-1.5 bottom-1.5 rounded-[3px] bg-black/85 px-1 text-[11px] leading-4 text-white">{c.duration}</span>}
                    </span>
                    <span className="flex flex-col gap-0.5">
                      <span className="line-clamp-2 font-medium text-ink">{c.title}</span>
                      <span className="truncate text-[11px] text-ink2">{[c.channel, c.viewsLabel].filter(Boolean).join(" · ")}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
    {asking && (
      <ConfirmDialog
        title={`Search YouTube for “${asking}”?`}
        detail="One DataForSEO YouTube search, billed to your DataForSEO account. RanknestAI doesn't list its price. Saving thumbnails as templates afterwards is free."
        confirmLabel="Search"
        tone="primary"
        onConfirm={() => {
          const topic = asking;
          setAsking(null);
          void searchNow(topic);
        }}
        onCancel={() => setAsking(null)}
      />
    )}
    </>
  );
}
