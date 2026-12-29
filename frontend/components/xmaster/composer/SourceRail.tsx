"use client";

/**
 * The composer's left rail: where the raw material comes from.
 *
 * All four buttons are the same operation with different inputs — turn something into a draft
 * this account would post — so they share one endpoint and one busy state. The rail is on the
 * left because it is the step before writing, and reading left-to-right is the order of work.
 *
 * WHAT COSTS MONEY: only the four buttons write (your AI model, plus one free web search while
 * "Search the web first" is on), and choosing a picture in "From a document" asks your AI model to
 * read it. Typing, pasting and switching between post, thread and video are all free.
 *
 * Writing asks the price question first: the app answers with the price and a one-time approval, and
 * only that same request, sent again with it, is paid for (lib/x/paid). Joining writing that's already
 * running, or getting what was already written, never asks.
 */

import { useRef, useState } from "react";
import Link from "next/link";
import { CirclePlay, FileText, Globe, Sparkles } from "lucide-react";
import { SiteInput } from "@/components/settings/primitives";
import { useKept } from "../kept";
import { arrived as isHereNow, type WithPaid } from "../paid";
import { send } from "../send";
import { Button, Card, ChoiceCards, ConfirmDialog, fileClass, inputClass, LINK, Notice, Spinner, Switch } from "../ui";
import { docs, docText, landDoc, setDoc } from "./docBox";

export type ComposeMode = "post" | "thread" | "video";
export type ComposeSource = "url" | "youtube" | "document" | "brain";
export type VideoMode = "script" | "showcase";

export interface ComposeResult {
  title?: string;
  text?: string;
  parts?: string[];
  hook?: string;
  script?: string;
  showcase?: string;
  materialLabel?: string;
}

export function SourceRail({
  property,
  mode,
  parts,
  onParts,
  videoMode,
  onVideoMode,
  onStart,
  onResult,
  onEnd,
  place,
  writing = false,
  reading: readingElsewhere = false,
  webSearchDefault,
  indexHref,
}: {
  property: string;
  mode: ComposeMode;
  parts: number;
  onParts: (n: number) => void;
  videoMode: VideoMode;
  onVideoMode: (m: VideoMode) => void;
  /** Something is being written. Returns what to call once it has arrived, or won't. */
  onStart?: () => () => void;
  /** Can be called after this page has gone, because writing can take a while. */
  onResult: (r: WithPaid<ComposeResult>) => void;
  /** A request that can cost money has ended, however it went. */
  onEnd: () => void;
  /** Where a result goes, if this page is left before it arrives. */
  place: string;
  /** Something is already being written for this work, so no other can start. */
  writing?: boolean;
  /** A picture is already being read. */
  reading?: boolean;
  /** The profile's default, from Settings. Overridable per generation. */
  webSearchDefault?: boolean;
  /** This profile's Index page, for a message that says to add sources there. */
  indexHref: string;
}) {
  const [source, setSource] = useState<ComposeSource>("brain");
  const [url, setUrl] = useState("");
  useKept(docs);
  const doc = docText(property);
  const [seed, setSeed] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Per-generation override of the Settings default. Searching costs a call, and sometimes the
  // post is about something the user already knows.
  const [webSearch, setWebSearch] = useState(webSearchDefault ?? true);
  const [reading, setReading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  /** Before the buttons can be drawn as busy: two quick presses must never pay twice. */
  const running = useRef(false);
  /** The price question, for exactly the request that was sent. A yes sends that one again, once. */
  const [asking, setAsking] = useState<{ src: ComposeSource; body: object; place: string; price: string; approval: string; changed: string | null } | null>(null);

  async function run(src: ComposeSource, again?: { body: object; place: string; approval: string }) {
    if (running.current || writing) return;
    running.current = true;
    const arrived = onStart?.();
    setSource(src);
    setBusy(true);
    setError(null);
    const body = again?.body ?? {
      property,
      mode,
      source: src,
      url: src === "url" || src === "youtube" ? url.trim() : undefined,
      text: src === "document" ? doc.trim() : undefined,
      seed: seed.trim() || undefined,
      parts,
      videoMode,
      webSearch,
    };
    const at = again?.place ?? place;
    const r = await send<WithPaid<ComposeResult>>("POST", "/api/x/compose", again ? { ...body, approval: again.approval } : body, at);
    const ask = !r.ok && r.data && (r.data as { error?: unknown }).error === "approve" ? (r.data as unknown as { price?: unknown; approval?: unknown; message?: unknown }) : null;
    if (r.ok) {
      isHereNow(r.data.paid);
      onResult(r.data);
    } else if (ask && typeof ask.approval === "string" && typeof ask.price === "string") {
      setAsking({ src, body, place: at, price: ask.price, approval: ask.approval, changed: again ? String(ask.message ?? "") : null });
    } else setError(`${r.reason}${r.status === 0 ? " If it was written, it'll be here when RanknestAI answers." : ""}`);
    running.current = false;
    setBusy(false);
    arrived?.();
    onEnd();
  }

  const KIND = mode === "thread" ? "thread" : mode === "video" ? "video script" : "post";

  async function readFile(file: File | undefined) {
    if (!file || reading || readingElsewhere) return;
    setReading(true);
    setError(null);
    const form = new FormData();
    form.append("property", property);
    form.append("file", file);
    const r = await send<WithPaid<{ text?: string }>>("POST", "/api/x/extract", form, "read");
    if (r.ok) landDoc(property, r.data.text ?? "", r.data.paid?.id);
    else setError(r.reason);
    setReading(false);
    if (fileRef.current) fileRef.current.value = "";
    onEnd();
  }

  const spinning = (s: ComposeSource) => busy && source === s;
  const blocked = busy || writing;

  const about = mode === "video" ? "What should the video cover?" : "What should it be about?";

  return (
    <div className="flex flex-col gap-3">
      <Card as="section" aria-label="Start from" className="flex flex-col gap-3">
        <h3 className="font-semibold">Start from</h3>

        <input
          value={seed}
          onChange={(e) => setSeed(e.target.value)}
          aria-label={about}
          placeholder={about}
          className={inputClass}
        />

        {mode === "video" && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-ink2">Kind of video</span>
            <ChoiceCards
              label="Kind of video"
              value={videoMode}
              onChange={onVideoMode}
              options={[
                ["script", "Talking", "You on camera"],
                ["showcase", "Showcase", "No speaker"],
              ]}
            />
            <p className="text-[11px] leading-4 text-ink2">
              {videoMode === "showcase"
                ? "A build, a cook, a design walkthrough, a side-by-side. On-screen text does the talking."
                : "One person to camera. The words carry it."}
            </p>
          </div>
        )}

        {mode === "thread" && (
          <label className="flex items-center justify-between gap-2 text-ink2">
            Posts in the thread
            <input
              type="number"
              min={2}
              max={15}
              value={parts}
              onChange={(e) => onParts(Number(e.target.value))}
              className={`${inputClass} !w-16 text-right tabular-nums`}
            />
          </label>
        )}

        <Switch
          label="Search the web first"
          hint="Fresh context for this draft. Costs one search."
          on={webSearch}
          onChange={setWebSearch}
        />

        <Button
          variant="primary"
          className="h-auto min-h-8 py-1.5 whitespace-normal"
          onClick={() => void run("brain")}
          disabled={blocked}
          aria-busy={spinning("brain") || undefined}
        >
          {spinning("brain") ? <Spinner /> : <Sparkles aria-hidden />}
          Generate from your index
        </Button>
        {writing && !busy && (
          <p role="status" className="flex items-start gap-1.5 text-[11px] leading-4 text-ink2">
            <Spinner className="mt-0.5 size-3" />
            <span>Already being written. It&apos;ll be here when it&apos;s ready, and you won&apos;t pay again.</span>
          </p>
        )}
      </Card>

      <Card as="section" aria-label="From a link" className="flex flex-col gap-2.5">
        <label htmlFor="xc-url" className="font-medium">From a link</label>
        <SiteInput
          id="xc-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://… or a YouTube URL"
        />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(92px,1fr))] gap-1.5">
          <Button className="px-1.5" onClick={() => void run("url")} disabled={blocked || !url.trim()}>
            {spinning("url") ? <Spinner /> : <Globe aria-hidden />}
            Page
          </Button>
          <Button className="px-1.5" onClick={() => void run("youtube")} disabled={blocked || !url.trim()}>
            {spinning("youtube") ? <Spinner /> : <CirclePlay aria-hidden />}
            YouTube
          </Button>
        </div>
      </Card>

      <Card as="section" aria-label="From a document" className="flex flex-col gap-2.5">
        <label htmlFor="xc-doc" className="font-medium">From a document</label>
        <textarea
          id="xc-doc"
          value={doc}
          onChange={(e) => setDoc(property, () => e.target.value)}
          rows={4}
          placeholder="Paste notes, a transcript, a draft…"
          className={inputClass}
        />

        {/* Reading a file fills the box rather than generating straight from it, so the user can
            see and trim what the model will actually be given. It is NOT indexed — writing one
            post from a document is a different intention from adding it to the brain. */}
        <input
          ref={fileRef}
          type="file"
          aria-label="Read a file into the box"
          accept=".txt,.md,.csv,.json,application/pdf,image/*"
          disabled={reading || readingElsewhere}
          onChange={(e) => void readFile(e.target.files?.[0])}
          className={fileClass}
        />
        {(reading || readingElsewhere) && (
          <p role="status" className="flex items-center gap-1.5 text-[11px] text-ink2">
            <Spinner className="size-3" /> Reading the file…
          </p>
        )}
        <p className="text-[11px] leading-4 text-ink2">
          Text, PDF or an image. Its contents land in the box above; nothing is indexed. Reading an
          image uses your AI model, which can cost money. Text and PDFs are free.
        </p>

        <Button onClick={() => void run("document")} disabled={blocked || !doc.trim()}>
          {spinning("document") ? <Spinner /> : <FileText aria-hidden />}
          Write from this
        </Button>
      </Card>

      {asking && (
        <ConfirmDialog
          title={`Write this ${KIND}?`}
          detail={[asking.changed, asking.price, "Your yes is for this one only."].filter(Boolean).join(" ")}
          confirmLabel={`Write the ${KIND}`}
          tone="primary"
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            const { src, body, place: at, approval } = asking;
            setAsking(null);
            void run(src, { body, place: at, approval });
          }}
        />
      )}

      {error && (
        <div className="flex flex-col items-start gap-1.5">
          <Notice tone="bad">{error}</Notice>
          {/\bIndex page\b/.test(error) && (
            <Link href={indexHref} className={`text-xs ${LINK}`}>
              Open Index
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
