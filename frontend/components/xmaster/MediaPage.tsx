"use client";

/**
 * Every image this profile has generated or had uploaded.
 *
 * Generated images cost real money, so they should be findable and reusable rather than
 * regenerated because the user cannot remember where the last one went. Each tile carries the
 * post text it was made for, which is the only label anyone actually recognises it by.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, ImageIcon, LayoutGrid, Maximize2, Search, Table2, Trash2 } from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { PostPicture, postPictureFile } from "./pictures";
import { read, remove } from "./send";
import {
  Button, Card, ConfirmDialog, Dialog, Empty, Facts, FOCUS, IconButton, inputClass, InspectorHead, InspectorSection, Notice, Pagination, timeAgo,
} from "./ui";
import { useChoice } from "./useChoice";
import { useDelete } from "./useDelete";
import { useXProfile } from "./useXProfile";
import { XShell, XWaiting } from "./XShell";

interface Asset {
  id: string;
  seq: number;
  kind: string;
  label: string | null;
  sourceUrl: string | null;
  status: string;
  createdAt: string;
}

const PAGE_SIZE = 12;

const VIEWS: PageView<"sheet" | "table">[] = [
  { value: "sheet", label: "Contact sheet", icon: LayoutGrid },
  { value: "table", label: "Table", icon: Table2 },
];

const SORT: SortColumns<Asset> = {
  seq: (a) => a.seq,
  label: (a) => a.label,
  created: (a) => a.createdAt,
};

/** Downloads the app's own saved file. Nothing shows when it isn't one. */
function DownloadLink({ asset, full = false }: { asset: Asset; full?: boolean }) {
  const file = postPictureFile(asset.sourceUrl);
  if (!file) return null;
  return full ? (
    <a href={file} download className="rn-btn rn-btn-pri">
      <Download aria-hidden /> Download
    </a>
  ) : (
    <a href={file} download aria-label={`Download image #${asset.seq}`} title="Download" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
      <Download aria-hidden />
    </a>
  );
}

export function MediaPage({ handle }: { handle: string }) {
  const narrow = useNarrow();
  const { profile, owner, property, loading } = useXProfile(handle);
  const [view, setView] = useChoice("view", ["sheet", "table"] as const, "sheet");
  // Undefined until something is picked, null once the panel is closed.
  const [pickedId, setPickedId] = useState<string | null | undefined>(undefined);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<Asset | null>(null);

  const load = useCallback(async () => {
    const j = await read<{ assets?: Asset[] }>(`/api/x/assets?property=${encodeURIComponent(property)}`);
    if (j) setAssets(j.assets ?? []);
  }, [property]);

  useEffect(() => { if (property) void load(); }, [property, load]);

  const deletion = useDelete<Asset>(async (a) => {
    const reason = await remove(`/api/x/assets?id=${a.id}`);
    if (reason) return reason;
    setAssets((all) => all.filter((x) => x.id !== a.id));
    void load();
    return null;
  });

  // Only rows that actually have a servable file — an uploaded PDF is a source, not media. The
  // address is checked as the browser will read it: "/api/../…" starts with /api/ too.
  const images = useMemo(() => assets.filter((a) => a.kind === "image" && postPictureFile(a.sourceUrl) !== null), [assets]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? images.filter((a) => (a.label ?? "").toLowerCase().includes(needle)) : images;
  }, [images, q]);

  const sort = useTableSort(filtered, SORT, { onSort: () => setPage(0) });
  const rows = view === "table" ? sort.rows : filtered;
  const shown = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  const selected = pickedId === undefined ? (narrow ? null : (shown[0] ?? null)) : (images.find((a) => a.id === pickedId) ?? null);
  const name = (a: Asset) => a.label || "Untitled";
  const pick = (a: Asset) => setPickedId(a.id);
  const buttons = (a: Asset) => (
    <span className="flex shrink-0">
      <DownloadLink asset={a} />
      <IconButton label={`Delete image #${a.seq}`} title="Delete image" onClick={() => deletion.ask(a)}>
        <Trash2 aria-hidden />
      </IconButton>
    </span>
  );

  return (
    <>
      <PageTools views={images.length > 0 ? VIEWS : undefined} view={view} onView={(next) => { setView(next); setPage(0); }} ask={`Which pictures work best with @${profile.handle}'s X posts?`} />
      <XShell
        profile={profile}
        owner={owner}
        title="Media"
        subtitle="Everything generated for this profile. Reuse it instead of paying to make it twice."
        actions={<span className="rn-tag">{images.length} {images.length === 1 ? "image" : "images"}</span>}
        inspectorLabel="Image details"
        inspector={
          selected && (
            <>
              <InspectorHead kicker={`Image #${selected.seq}`} title={name(selected)} onClose={() => setPickedId(null)} />
              <InspectorSection>
                <PostPicture url={selected.sourceUrl} alt={name(selected)} className="block h-auto w-full max-w-[248px] rounded-md border border-line" />
                <Facts rows={[["Created", timeAgo(selected.createdAt)], ["In your brain", "No"]]} />
              </InspectorSection>
              <InspectorSection title="Actions">
                <DownloadLink asset={selected} full />
                <Button onClick={() => setOpen(selected)}>
                  <Maximize2 aria-hidden /> Open large
                </Button>
                <Button onClick={() => deletion.ask(selected)}>
                  <Trash2 aria-hidden /> Delete image
                </Button>
              </InspectorSection>
            </>
          )
        }
      >
        {images.length > 0 && (
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute top-[9px] left-2.5 size-3.5 text-ink3" aria-hidden />
            <input
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(0); }}
              aria-label="Search by the post it was made for"
              placeholder="Search by the post it was made for"
              className={`${inputClass} pl-8`}
            />
          </div>
        )}

        {shown.length === 0 ? (
          <Empty title={q ? "Nothing matches" : "No media yet"}>
            {q
              ? "Try a different search."
              : "Images generated in the composer show up here automatically."}
          </Empty>
        ) : (
          <>
            {view === "table" ? (
              <Card as="section" padded={false} aria-label="Images" className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="rn-tbl min-w-[520px]">
                    <thead>
                      <tr>
                        <SortableTh sort={sort} col="seq">
                          <span aria-hidden>#</span>
                          <span className="sr-only">Number</span>
                        </SortableTh>
                        <SortableTh sort={sort} col="label">Post it was made for</SortableTh>
                        <SortableTh sort={sort} col="created">Created</SortableTh>
                        <th scope="col" className="text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((a) => (
                        <tr key={a.id} className={selected?.id === a.id ? "[&>td]:!bg-tint" : undefined}>
                          <td className="text-ink3 tabular-nums">{a.seq}</td>
                          <td>
                            <button type="button" aria-pressed={selected?.id === a.id} onClick={() => pick(a)} className={`flex cursor-pointer items-center gap-2.5 rounded-sm text-left hover:text-acc-ink ${FOCUS}`}>
                              <span className="block h-10 w-8 shrink-0 overflow-hidden rounded border border-line">
                                <PostPicture url={a.sourceUrl} alt="" className="block h-full !min-h-0 w-full overflow-hidden object-cover" />
                              </span>
                              <span className="[overflow-wrap:anywhere]">{name(a)}</span>
                            </button>
                          </td>
                          <td className="whitespace-nowrap text-ink2">{timeAgo(a.createdAt)}</td>
                          <td>
                            <div className="flex justify-end">{buttons(a)}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            ) : (
              <ul aria-label="Images" className="grid grid-cols-[repeat(auto-fill,minmax(min(130px,100%),1fr))] gap-4 rounded-lg border border-line bg-sunk px-4 pt-3 pb-4 text-xs">
                {shown.map((a) => {
                  const on = selected?.id === a.id;
                  return (
                    <li key={a.id} className="flex min-w-0 flex-col">
                      <div className="flex items-center justify-between gap-1">
                        <span className={`text-[11px] tabular-nums ${on ? "text-acc-ink" : "text-ink3"}`}>#{a.seq}</span>
                        {buttons(a)}
                      </div>
                      <button
                        type="button"
                        aria-label={`Open image #${a.seq}: ${name(a)}`}
                        onClick={() => setOpen(a)}
                        className={`block w-full cursor-pointer overflow-hidden border bg-panel ${on ? "border-acc ring-1 ring-acc" : "border-line"} ${FOCUS}`}
                      >
                        <PostPicture url={a.sourceUrl} alt={name(a)} className="block aspect-[4/5] w-full object-cover" />
                      </button>
                      <button type="button" aria-pressed={on} title={name(a)} onClick={() => pick(a)} className={`mt-2 flex cursor-pointer flex-col rounded-sm text-left text-[11px] leading-4 hover:text-acc-ink ${FOCUS}`}>
                        <span className="line-clamp-2 [overflow-wrap:anywhere]">{name(a)}</span>
                        <span className="text-ink3">{timeAgo(a.createdAt)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPage={setPage} />
          </>
        )}

        <p className="flex items-start gap-1.5 text-[11px] leading-4 text-ink2">
          <ImageIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
          Generated images are not indexed into your brain. The post they illustrate already is,
          and captioning your own generated art would feed the model its own output.
        </p>
      </XShell>

      {open && (
        <Dialog title={`Image #${open.seq}`} onClose={() => setOpen(null)} className="max-w-2xl">
          <div className="flex min-h-0 flex-1 justify-center overflow-y-auto bg-sunk p-4">
            <PostPicture url={open.sourceUrl} alt={name(open)} className="block h-auto max-h-[calc(var(--page-h)-160px)] w-auto max-w-full self-center object-contain" />
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs">
            <p className="min-w-0 flex-[1_1_240px] [overflow-wrap:anywhere]">{open.label}</p>
            <DownloadLink asset={open} full />
          </div>
        </Dialog>
      )}

      {deletion.item && (
        <ConfirmDialog
          title="Delete this image?"
          detail="The file is removed. Any post already using it keeps the reference, which will then be broken."
          confirmLabel="Delete image"
          busy={deletion.busy}
          onCancel={deletion.cancel}
          onConfirm={() => void deletion.confirm()}
        >
          {deletion.problem && <Notice tone="bad">{deletion.problem}</Notice>}
        </ConfirmDialog>
      )}
    </>
  );
}
