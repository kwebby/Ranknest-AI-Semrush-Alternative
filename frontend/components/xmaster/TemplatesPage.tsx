"use client";

/**
 * The template library, distilled from the X-virality study.
 *
 * Every card states its evidence inline — n, the measured lift on both metrics, and whether it
 * survived FDR correction — because a template that "works" is a claim, and the user deserves
 * to see how strong the claim is before they build a post on it. Only two rows in the whole
 * library clear FDR; the rest are labelled directional rather than dressed up as measured.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChartScatter, LayoutGrid, PenLine, Search } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import type { XTemplate } from "@/lib/x/types";
import { along, axisRange, firstLines, partLines, signed, templateParts, type TemplatePart } from "./logic";
import { templateItem } from "./rowItems";
import { Button, Card, Empty, Facts, FOCUS, inputClass, InspectorHead, InspectorSection, LINK, Pagination } from "./ui";
import { useChoice } from "./useChoice";
import { useXProfile } from "./useXProfile";
import { profileHref, XShell, XWaiting } from "./XShell";

type Lane = "all" | "reach" | "saves";
const LANE_KEYS: readonly Lane[] = ["all", "reach", "saves"];
const LANES: { value: Lane; label: string }[] = [
  { value: "all", label: "All" },
  { value: "reach", label: "Best for reach" },
  { value: "saves", label: "Best for saves" },
];

const VIEWS: PageView<"patterns" | "trade">[] = [
  { value: "patterns", label: "Patterns", icon: LayoutGrid },
  { value: "trade", label: "Trade-off", icon: ChartScatter },
];

/** A card shows this much of a long pattern until it's opened. */
const LONG = 5;

const PAGE_SIZE = 9;

export function TemplatesPage({ handle }: { handle: string }) {
  const narrow = useNarrow();
  const { profile, owner, loading } = useXProfile(handle);
  const [templates, setTemplates] = useState<XTemplate[]>([]);
  const [q, setQ] = useState("");
  const [lane, setLane] = useChoice<Lane>("best", LANE_KEYS, "all");
  const [view, setView] = useChoice("view", ["patterns", "trade"] as const, "patterns");
  const [page, setPage] = useState(0);
  const [full, setFull] = useState<Record<string, boolean>>({});
  // The trade-off's details. Undefined until something is picked, null once closed.
  const [pickedId, setPickedId] = useState<string | null | undefined>(undefined);

  const load = useCallback(async () => {
    const j = await fetch("/api/x/templates", { cache: "no-store" }).then((r) => r.json());
    setTemplates(j.templates ?? []);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return templates
      .filter((t) => {
        if (lane === "reach" && !((t.reachLift ?? 0) > 0)) return false;
        if (lane === "saves" && !((t.savesLift ?? 0) > 0)) return false;
        if (!needle) return true;
        return `${t.name} ${t.description ?? ""} ${t.shape} ${t.skeleton}`.toLowerCase().includes(needle);
      })
      .sort((a, b) => {
        // Evidence first: an FDR-backed row outranks a bigger but unverified number.
        if (a.significant !== b.significant) return a.significant ? -1 : 1;
        const key = lane === "saves" ? "savesLift" : "reachLift";
        return (b[key] ?? -999) - (a[key] ?? -999);
      });
  }, [templates, q, lane]);

  const shown = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  const trade = view === "trade" && shown.length > 0;
  const selected = !trade ? null : pickedId === undefined ? (narrow ? null : filtered[0]) : (filtered.find((t) => t.id === pickedId) ?? null);
  const backed = templates.filter((t) => t.significant).length;
  const write = (t: XTemplate) => `${profileHref(handle, "compose")}?template=${t.id}`;

  return (
    <>
      <PageTools
        views={VIEWS}
        view={view}
        onView={(next) => {
          setView(next);
          setPickedId(undefined);
        }}
        ask="Which X post template should I use for more reach, and which for more saves?"
      />
      <XShell
        profile={profile}
        owner={owner}
        title="Templates"
        subtitle="Post structures measured across 21,864 posts. Shapes, not scripts."
        actions={
          templates.length > 0 && (
            <span className="text-[11px] text-ink2">
              {backed} of {templates.length} {backed === 1 ? "is" : "are"} FDR-backed. The rest are directional.
            </span>
          )
        }
        inspectorLabel="Template details"
        inspector={
          selected && (
            <>
              <InspectorHead kicker="Template" title={<><span className="text-ink3">#{selected.seq}</span> {selected.name}</>} onClose={() => setPickedId(null)} />
              <InspectorSection>
                {selected.description && <p className="leading-[18px] text-ink2">{selected.description}</p>}
                <Facts
                  rows={[
                    ["Evidence", selected.significant ? "FDR-backed" : "directional"],
                    ["Reach", selected.reachLift == null ? "—" : signed(selected.reachLift)],
                    ["Saves", selected.savesLift == null ? "—" : signed(selected.savesLift)],
                    ["Sample size", selected.sampleN == null ? "—" : `${selected.sampleN.toLocaleString()} posts`],
                    ["Best as", selected.bestFormat ?? "None stands out"],
                  ]}
                />
              </InspectorSection>
              <InspectorSection title="The shape, part by part">
                <Shape parts={templateParts(selected.skeleton)} long />
                <p className="text-[11px] leading-4 text-ink2">Highlighted text is a slot. Replace it with your own words.</p>
              </InspectorSection>
              <InspectorSection title="Actions">
                <Link href={write(selected)} className="rn-btn rn-btn-pri">
                  <PenLine aria-hidden /> Write from this
                </Link>
                <RowActions item={() => templateItem(selected)} alwaysVisible className="-ml-1.5" />
              </InspectorSection>
            </>
          )
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-[9px] left-2.5 size-3.5 text-ink3" aria-hidden />
            <input
              value={q}
              onChange={(e) => { setQ(e.target.value); setPage(0); }}
              aria-label="Search templates"
              placeholder="Search templates"
              className={`${inputClass} pl-8`}
            />
          </div>
          <Segmented label="Best for" options={LANES} value={lane} onChange={(l) => { setLane(l); setPage(0); }} />
        </div>

        {shown.length === 0 ? (
          <Empty
            title="No templates match"
            action={(q || lane !== "all") && <Button onClick={() => { setQ(""); setLane("all"); setPage(0); }}>Clear</Button>}
          >
            Try a different search or clear the filter.
          </Empty>
        ) : trade ? (
          <TradeOff templates={filtered} picked={selected?.id ?? null} onPick={setPickedId} />
        ) : (
          <>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-3">
              {shown.map((t) => {
                const parts = templateParts(t.skeleton);
                const long = partLines(parts) > LONG;
                return (
                  <Card key={t.id} as="article" padded={false} aria-label={t.name} className="flex flex-col gap-2 px-3.5 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="min-w-0 text-[13px] leading-5 font-semibold [overflow-wrap:anywhere]">
                        <span className="text-ink3">#{t.seq}</span> {t.name}
                      </h3>
                      {t.significant ? <StatusMark tone="ok" className="shrink-0 text-[11px]">FDR-backed</StatusMark> : <span className="rn-tag">directional</span>}
                    </div>

                    {t.description && (
                      <p title={t.description} className="line-clamp-3 text-[11px] leading-4 text-ink2">
                        {t.description}
                      </p>
                    )}

                    <Shape parts={long && !full[t.id] ? firstLines(parts, LONG - 1) : parts} />
                    {long && (
                      <button
                        type="button"
                        aria-expanded={!!full[t.id]}
                        aria-label={`${full[t.id] ? "Show less of" : "Show more of"} ${t.name}`}
                        onClick={() => setFull((f) => ({ ...f, [t.id]: !f[t.id] }))}
                        className={`cursor-pointer self-start text-[11px] ${LINK}`}
                      >
                        {full[t.id] ? "Show less" : "Show more"}
                      </button>
                    )}

                    <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <div className="flex min-w-0 flex-[1_1_180px] flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-ink2 tabular-nums">
                        {t.reachLift != null && <Lift value={t.reachLift} what="reach" />}
                        {t.savesLift != null && <Lift value={t.savesLift} what="saves" />}
                        {t.sampleN != null && <span>n={t.sampleN.toLocaleString()}</span>}
                        {t.bestFormat && <span>best as {t.bestFormat}</span>}
                      </div>
                      <RowActions item={() => templateItem(t)} alwaysVisible className="-mr-1.5" />
                    </div>

                    <Link href={write(t)} className="rn-btn rn-btn-pri">
                      <PenLine aria-hidden /> Write from this
                    </Link>
                  </Card>
                );
              })}
            </div>
            <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPage={setPage} />
          </>
        )}

        <p className="text-[11px] leading-[17px] text-ink2">
          Lifts compare posts that already performed against each other, so they say
          &ldquo;among winners, this shape did better&rdquo; — never &ldquo;this will make a post
          win&rdquo;. Reach and saves usually move in opposite directions: the one-liner buys reach
          and costs saves, the step-by-step does the reverse.
        </p>
      </XShell>
    </>
  );
}

const Lift = ({ value, what }: { value: number; what: string }) => (
  <StatusMark tone={value > 0 ? "ok" : "bad"}>
    {signed(value, 0)} {what}
  </StatusMark>
);

/** A template, part by part, with its slots picked out. */
function Shape({ parts, long = false }: { parts: readonly TemplatePart[]; long?: boolean }) {
  return (
    <ol aria-label="The shape, part by part" className="flex flex-col gap-1">
      {parts.map((part, i) => (
        <li key={i} className={long ? "flex flex-col gap-1 rounded-md bg-raise px-2.5 py-2" : "grid grid-cols-[50px_minmax(0,1fr)] gap-2"}>
          <span className={`text-[11px] text-ink3 ${long ? "" : "pt-1.5"}`}>{long ? part.long : part.label}</span>
          <div className={`flex flex-col gap-1 text-[11px] leading-4 ${long ? "" : "rounded-[5px] bg-sunk px-2 py-1.5"}`}>
            {part.lines.map((line, k) => (
              <p key={k} className="[overflow-wrap:anywhere]">
                {line.map((bit, n) =>
                  bit.slot ? (
                    <span key={n} className="rounded-[3px] bg-tint box-decoration-clone px-[3px]">
                      {bit.text}
                    </span>
                  ) : (
                    <span key={n}>{bit.text}</span>
                  ),
                )}
              </p>
            ))}
          </div>
        </li>
      ))}
    </ol>
  );
}

const GROUPS: [name: string, note: string, test: (reach: number, saves: number) => boolean][] = [
  ["Up on both", "More reach and more saves", (r, s) => r > 0 && s > 0],
  ["Buys reach", "More reach, fewer saves", (r, s) => r > 0 && s <= 0],
  ["Buys saves", "More saves, less reach", (r, s) => r <= 0 && s > 0],
  ["Down on both", "Less reach and fewer saves", (r, s) => r <= 0 && s <= 0],
];

/** What each shape buys, and what it costs: reach and saves on one scale, with their numbers. */
function TradeOff({ templates, picked, onPick }: { templates: readonly XTemplate[]; picked: string | null; onPick: (id: string) => void }) {
  const measured = templates.filter((t) => t.reachLift != null && t.savesLift != null);
  const rest = templates.filter((t) => !measured.includes(t));
  const [lo, hi] = axisRange(measured.flatMap((t) => [t.reachLift!, t.savesLift!]), 20);
  const at = (v: number) => along(v, lo, hi);
  const groups: { name: string; note: string; rows: XTemplate[] }[] = [
    ...GROUPS.map(([name, note, test]) => ({ name, note, rows: measured.filter((t) => test(t.reachLift!, t.savesLift!)) })),
    { name: "Not measured on both", note: "Only one of the two was measured", rows: rest },
  ].filter((g) => g.rows.length > 0);

  return (
    <Card as="section" padded={false} aria-labelledby="x-trade" className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line px-4 py-2.5">
        <h2 id="x-trade" className="font-semibold">
          What each shape buys, and what it costs
        </h2>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-full bg-s1" /> Reach (circle)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2 rotate-45 bg-s2" /> Saves (diamond)
          </span>
          <span>Filled: FDR-backed. Outline: directional.</span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[700px]">
          <thead>
            <tr>
              <th scope="col">Template</th>
              <th scope="col" className="w-[260px]">
                <span className="flex justify-between gap-2 tabular-nums">
                  <span>{signed(lo, 0)}</span>
                  <span>{signed((lo + hi) / 2, 0)}</span>
                  <span>{signed(hi, 0)}</span>
                </span>
              </th>
              <th scope="col" className="text-right">Reach</th>
              <th scope="col" className="text-right">Saves</th>
              <th scope="col" className="text-right">n</th>
              <th scope="col">Best as</th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.name} className="border-t border-line">
              <tr className="bg-sunk">
                <th scope="rowgroup" className="!text-ink">{g.name}</th>
                <td colSpan={5} className="text-[11px] text-ink2">{g.note}</td>
              </tr>
              {g.rows.map((t) => {
                const on = picked === t.id;
                const words = `Reach ${t.reachLift == null ? "not measured" : signed(t.reachLift)}, saves ${t.savesLift == null ? "not measured" : signed(t.savesLift)}`;
                const both = t.reachLift != null && t.savesLift != null;
                return (
                  <tr key={t.id} className={on ? "[&>td]:!bg-tint" : undefined}>
                    <td>
                      <button type="button" aria-pressed={on} onClick={() => onPick(t.id)} className={`cursor-pointer rounded-sm text-left hover:text-acc-ink ${FOCUS}`}>
                        <span className="text-ink3">#{t.seq}</span> {t.name}
                      </button>
                    </td>
                    <td>
                      <div role="img" aria-label={words} title={words} className="relative h-[18px]">
                        <span className="absolute -inset-y-2 w-px bg-line2" style={{ left: `${at(0)}%` }} />
                        {both && (
                          <span
                            className="absolute top-2 h-0.5 bg-ink3"
                            style={{ left: `${Math.min(at(t.reachLift!), at(t.savesLift!))}%`, width: `${Math.abs(at(t.reachLift!) - at(t.savesLift!))}%` }}
                          />
                        )}
                        {t.reachLift != null && (
                          <span className={`absolute top-[3px] -ml-1.5 size-3 rounded-full border-2 border-s1 ${t.significant ? "bg-s1" : "bg-panel"}`} style={{ left: `${at(t.reachLift)}%` }} />
                        )}
                        {t.savesLift != null && (
                          <span className={`absolute top-1 -ml-[5px] size-2.5 rotate-45 border-2 border-s2 ${t.significant ? "bg-s2" : "bg-panel"}`} style={{ left: `${at(t.savesLift)}%` }} />
                        )}
                      </div>
                    </td>
                    <td className="text-right tabular-nums">{t.reachLift == null ? "—" : signed(t.reachLift)}</td>
                    <td className="text-right tabular-nums">{t.savesLift == null ? "—" : signed(t.savesLift)}</td>
                    <td className="text-right tabular-nums">{t.sampleN?.toLocaleString() ?? "—"}</td>
                    <td className="text-ink2">{t.bestFormat ?? "None stands out"}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </Card>
  );
}
