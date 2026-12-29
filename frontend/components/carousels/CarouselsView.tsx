"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CircleAlert, LoaderCircle } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Frame } from "@/components/v2/Frame";
import { PageTools, usePageTitle } from "@/components/v2/PageTools";
import { StatusMark } from "@/components/v2/StatusMark";
import { useCarousels, type CarouselListItem } from "@/lib/carousels/useCarousels";
import { CarouselEditor } from "./CarouselEditor";
import { Cover } from "./Cover";
import { Blank, CAROUSEL_LINKS, Dialog, FOCUS, FixLink, Meter, Notice, ToolLinks } from "./parts";
import { fixFor } from "./refusal";
import { SetupPanel } from "./SetupPanel";
import { useOpened } from "./useOpened";

/**
 * /ai/carousels (a new carousel) and /ai/carousels/<id> (its editor).
 *
 * A carousel that has just been written opens in the editor here, without loading the page again, and
 * takes its own address. useOpened keeps the two in step, and says why each one opened starts afresh.
 */

export function CarouselsView({ initialId }: { initialId?: string }) {
  const opened = useOpened({ initialId, base: "/ai/carousels", fresh: "/ai/carousels", others: ["recent"] });
  return <OpenCarousel key={opened.session} id={opened.id} adopt={opened.adopt} />;
}

export function OpenCarousel({ id, adopt }: { id: string | null; adopt: (id: string) => void }) {
  const {
    doc,
    loading,
    progress,
    error,
    refusal,
    genIdx,
    genAll,
    stopping,
    elsewhere,
    notes,
    dismissNotes,
    askGenerate,
    loadDoc,
    updateSlide,
    patchDoc,
    askPaintOne,
    askPaintAll,
    stopAll,
    flushSave,
    conflicts,
    resolveConflicts,
    priceAsk,
    priceNote,
    dismissPriceNote,
  } = useCarousels();

  // The one this page was opened for. A new carousel gets its id later, and is already on screen then.
  const [asked] = useState(id);
  const [missing, setMissing] = useState(false);
  const [recent, setRecent] = useState<CarouselListItem[]>([]);

  usePageTitle(doc ? doc.title || "Untitled carousel" : null);

  useEffect(() => {
    if (!asked) return;
    let live = true;
    void Promise.resolve()
      .then(() => loadDoc(asked))
      .then((found) => {
        if (live) setMissing(!found);
      });
    return () => {
      live = false;
    };
  }, [asked, loadDoc]);

  const loadRecent = useCallback(async () => {
    const json = (await fetch("/api/carousels/job", { cache: "no-store" })
      .then((r) => r.json())
      .catch(() => null)) as { carousels?: CarouselListItem[] } | null;
    setRecent(json?.carousels ?? []);
  }, []);

  useEffect(() => {
    if (!asked) void Promise.resolve().then(() => loadRecent());
  }, [asked, loadRecent]);

  useEffect(() => {
    if (doc?.id && !asked) adopt(doc.id);
  }, [doc?.id, asked, adopt]);

  // The reason is above the form, so it can be out of sight in a small window. Show it as soon as it's there.
  const why = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) why.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  const onGenerate = useCallback(
    (payload: Parameters<typeof askGenerate>[0]) => {
      void askGenerate(payload).then(() => loadRecent());
    },
    [askGenerate, loadRecent],
  );

  // The price question before anything paid starts, and what's said instead of one. No hooks here.
  const price = (
    <>
      {priceAsk && (
        <ConfirmDialog
          title={priceAsk.title}
          detail={priceAsk.detail}
          confirmLabel={priceAsk.confirm}
          tone="primary"
          onConfirm={() => priceAsk.answer(true)}
          onCancel={() => priceAsk.answer(false)}
        />
      )}
      {priceNote && (
        <ConfirmDialog title="Nothing was started" detail={priceNote} confirmLabel="OK" tone="primary" onConfirm={dismissPriceNote} onCancel={dismissPriceNote} />
      )}
    </>
  );

  if (doc) {
    return (
      <>
      <CarouselEditor
        doc={doc}
        genIdx={genIdx}
        genAll={genAll}
        stopping={stopping}
        elsewhere={elsewhere}
        notes={notes}
        onDismissNotes={dismissNotes}
        onUpdateSlide={updateSlide}
        onPatchDoc={patchDoc}
        onGenerateOne={askPaintOne}
        onGenerateAll={askPaintAll}
        onStop={stopAll}
        onFlushSave={flushSave}
        conflicts={conflicts}
        onResolveConflicts={resolveConflicts}
      />
      {price}
      </>
    );
  }

  if (asked) {
    return (
      <Frame title="Carousels" tabs={<ToolLinks label="Carousels pages" links={CAROUSEL_LINKS} />}>
        <PageTools />
        {missing ? (
          <Blank icon={CircleAlert} title="This carousel couldn't be opened" role="alert">
            <p>It may have been deleted.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Link href="/ai/carousels/recent" className="rn-btn rn-btn-pri">
                See recent carousels
              </Link>
              <Link href="/ai/carousels" className="rn-btn">
                New carousel
              </Link>
            </div>
          </Blank>
        ) : (
          <Blank icon={LoaderCircle} role="status">
            <p>Opening the carousel…</p>
          </Blank>
        )}
        {price}
      </Frame>
    );
  }

  // A reason we know says where to put it right. For any other, it has always been the API keys.
  const fix = refusal ? fixFor(error) : "keys";

  return (
    <>
      <Frame
        flush
        title="Carousels"
        subtitle="AI writes a script slide by slide, then paints every slide in one consistent design"
        tabs={<ToolLinks label="Carousels pages" links={CAROUSEL_LINKS} current="/ai/carousels" />}
      >
        <SetupPanel onGenerate={onGenerate} busy={loading}>
          {error && (
            <div ref={why}>
              <Notice role="alert" actions={fix && <FixLink fix={fix} />}>
                <StatusMark tone="bad" wrap>
                  {refusal
                    ? `Couldn't generate this carousel. ${refusal}`
                    : `Couldn't generate this carousel (${error}). Check your API keys in Settings and try again.`}
                </StatusMark>
              </Notice>
            </div>
          )}
          <RecentStrip recent={recent} />
        </SetupPanel>
      </Frame>

      {loading && (
        <Dialog title="Writing your carousel">
          <div className="flex flex-col gap-3 p-4">
            <p role="status" className="text-ink2">{`${progress?.phase ?? "Working"}…`}</p>
            {progress && progress.total > 0 && (
              <Meter live label={progress.phase} value={Math.min(100, Math.round((progress.done / progress.total) * 100))} />
            )}
            <p className="text-[11px] text-ink2">{"Then you'll review the script before generating images."}</p>
          </div>
        </Dialog>
      )}
      {price}
    </>
  );
}

/** The last 12 carousels. Each opens in its own tab. */
function RecentStrip({ recent }: { recent: CarouselListItem[] }) {
  if (!recent.length) return null;
  return (
    <section aria-label="Recent carousels" className="flex flex-col gap-2 text-xs">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-ink">Recent</h2>
        <Link href="/ai/carousels/recent" className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
          View all
        </Link>
      </div>
      <ul className="-mx-1 flex gap-3 overflow-x-auto px-1 pt-1 pb-1.5">
        {recent.slice(0, 12).map((c) => (
          <li key={c.id} className="w-[88px] shrink-0">
            <Link href={`/ai/carousels/${c.id}`} className={`group flex flex-col gap-1 rounded-sm ${FOCUS}`}>
              <Cover carousel={c} className="border border-line2 group-hover:border-acc" />
              <span title={c.title} className="truncate text-[11px] text-ink">
                {c.title || "Untitled carousel"}
              </span>
              <span className="truncate text-[11px] text-ink3">
                {c.slideCount} slides · {c.ratio}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
