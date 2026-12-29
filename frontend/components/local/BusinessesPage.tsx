"use client";

/**
 * /local: the businesses of the property chosen in the sidebar, and adding one. Adding is one paid
 * Google Maps search (the price shows first), then picking the right result, which is free. The search
 * can start from one of the user's sites (components/local/add). `?add=1` (the header's business
 * selector, "Add a business") opens the add flow straight away.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Info, Plus, Store, Trash2 } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Frame } from "@/components/v2/Frame";
import { SiteIcon } from "@/components/v2/SiteIcon";
import type { LocalBusiness } from "@/lib/local/types";
import { AddBusiness } from "./add/AddBusiness";
import { LocalTabs, useLocalView, type LocalTab } from "./LocalTabs";
import { SECTIONS } from "./LocalShell";
import { businessHref } from "./href";
import { rememberedBusiness } from "./current";
import { Busy, ConfirmDialog, Empty, FOCUS, IconButton, LINK, Notice, Stars, usd } from "./ui";

type Summary = { latest: Record<string, Record<string, unknown> | null>; spent: number; runs: number; lastAt: string | null };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: unknown): string => (num(v) === null ? "—" : `${Math.round(num(v)! * 100)}%`);

type View = "list" | "add";

export function BusinessesPage() {
  const { selected, loading: propLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  const router = useRouter();
  const pathname = usePathname() ?? "/local";
  const params = useSearchParams();
  const [list, setList] = useState<LocalBusiness[] | null>(null);
  const [summaries, setSummaries] = useState<Record<string, Summary>>({});
  const [focusAdd, setFocusAdd] = useState(false);
  const [dropping, setDropping] = useState<LocalBusiness | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!property) return;
    try {
      const res = await fetch(`/api/local/businesses?property=${encodeURIComponent(property)}`, { cache: "no-store" });
      const json = (await res.json()) as { businesses?: LocalBusiness[]; summaries?: Record<string, Summary>; error?: string };
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setList(json.businesses ?? []);
      setSummaries(json.summaries ?? {});
    } catch (err) {
      setProblem((err as Error).message);
      setList([]);
    }
  }, [property]);

  useEffect(() => {
    setList(null);
    void load();
  }, [load]);

  // "Add a business" from the header's selector: open the flow, then take `add` off the address so a
  // reload doesn't open it again.
  const tabs: LocalTab<View>[] = [
    { key: "list", label: "Businesses", icon: Store, count: list?.length ?? null },
    { key: "add", label: "Add a business", icon: Plus },
  ];
  const [chosen, setView] = useLocalView(tabs, "list");
  const askedToAdd = params.get("add") === "1";
  useEffect(() => {
    if (!askedToAdd) return;
    setView("add");
    setFocusAdd(true);
    const rest = new URLSearchParams(params.toString());
    rest.delete("add");
    router.replace(rest.size ? `${pathname}?${rest.toString()}` : pathname, { scroll: false });
  }, [askedToAdd, params, pathname, router]);

  // With no business yet, adding one is the only thing to do.
  const view: View = list !== null && list.length === 0 ? "add" : chosen;
  const current = list ? (rememberedBusiness(property) ?? list[0]?.id) : null;

  async function drop(b: LocalBusiness) {
    const res = await fetch(`/api/local/businesses/${encodeURIComponent(b.id)}`, { method: "DELETE" });
    if (!res.ok) setProblem(((await res.json().catch(() => ({}))) as { message?: string }).message ?? "Couldn't delete it.");
    setDropping(null);
    await load();
  }

  const subtitle = "Your Google Maps listings: map grid rankings, competitors, keyword gaps, AI answers and reviews.";
  return (
    <>
      <Frame
        title={
          <span className="inline-flex items-center gap-1.5">
            Businesses
            <Tooltip label={subtitle}>
              <button type="button" aria-label={`About Businesses: ${subtitle}`} className={`rounded-full text-ink3 hover:text-ink2 ${FOCUS}`}>
                <Info className="size-3.5" aria-hidden />
              </button>
            </Tooltip>
          </span>
        }
        tabs={property && list ? <LocalTabs tabs={tabs} value={view} onChange={setView} label="Business sections" /> : undefined}
      >
        {!property ? (
          propLoading ? <Busy>Loading…</Busy> : <Empty icon={Store} title="Choose a property first">Businesses belong to a property. Pick one in the sidebar, or connect Search Console.</Empty>
        ) : list === null ? (
          <Busy>Loading businesses…</Busy>
        ) : (
          <>
            {problem && <Notice tone="bad">{problem}</Notice>}
            {view === "add" && (
              <AddBusiness
                property={property}
                have={new Map(list.map((b) => [b.cid, b]))}
                focus={focusAdd}
                onAdded={(b) => router.push(businessHref(b.id))}
                onStayed={() => {
                  setView("list");
                  void load();
                }}
              />
            )}
            {view === "list" && list.length > 0 && (
              <section aria-label="Businesses" className="min-w-0 rounded-lg border border-line bg-panel">
                <div className="overflow-x-auto">
                  <table className="rn-tbl w-full">
                    <caption className="sr-only">Your businesses with their latest results</caption>
                    <thead>
                      <tr>
                        <th scope="col">Business</th>
                        <th scope="col">Google</th>
                        <th scope="col" className="text-right" title="Share of map points in the top 3, latest scan">Top 3 on the map</th>
                        <th scope="col" className="text-right" title="Share of AI answers that name the business, latest check">Named by AI</th>
                        <th scope="col" className="text-right" title="Share of pulled reviews with an owner reply">Reviews answered</th>
                        <th scope="col" className="text-right">Keyword gaps</th>
                        <th scope="col" className="text-right">Keywords</th>
                        <th scope="col" className="text-right">Spent</th>
                        <th scope="col">Open</th>
                        <th scope="col"><span className="sr-only">Delete</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {list.map((b) => {
                        const sum = summaries[b.id];
                        const grid = sum?.latest.grid, ai = sum?.latest.ai, reviews = sum?.latest.reviews, gaps = sum?.latest.gaps;
                        return (
                          <tr key={b.id}>
                            <td className="max-w-[320px]">
                              <div className="flex min-w-0 items-center gap-2">
                                {b.domain ? <SiteIcon site={b.domain} /> : <Store className="size-4 shrink-0 text-ink2" aria-hidden />}
                                <Link href={businessHref(b.id)} className={`${LINK} truncate`}>{b.name}</Link>
                                {b.id === current && <span className="rn-tag" title="The Local tools in the sidebar work on this one">Current</span>}
                              </div>
                              <div className="truncate pl-6 text-[11px] text-ink2">{[b.category, b.city].filter(Boolean).join(" · ")}</div>
                            </td>
                            <td className="whitespace-nowrap"><Stars rating={b.rating} reviews={b.reviews} /></td>
                            <td className="text-right tabular-nums" title={grid ? `for “${String(grid.keyword ?? "")}”` : "No scan yet"}>{pct(grid?.solv)}</td>
                            <td className="text-right tabular-nums">{pct(ai?.share)}</td>
                            <td className="text-right tabular-nums">{pct(reviews?.responseRate)}</td>
                            <td className="text-right tabular-nums">{num(gaps?.gaps) ?? "—"}</td>
                            <td className="text-right tabular-nums">{b.keywords.length}</td>
                            <td className="text-right tabular-nums">{sum ? usd(sum.spent) : "—"}</td>
                            <td>
                              <div className="flex items-center gap-0.5">
                                {SECTIONS.map((s) => {
                                  const Icon = s.icon;
                                  return (
                                    <Link key={s.key} href={businessHref(b.id, s.key)} aria-label={`${s.label} for ${b.name}`} title={s.label} className={`rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm ${FOCUS}`}>
                                      <Icon aria-hidden />
                                    </Link>
                                  );
                                })}
                              </div>
                            </td>
                            <td>
                              <IconButton label={`Delete ${b.name}`} onClick={() => setDropping(b)}>
                                <Trash2 aria-hidden />
                              </IconButton>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}
      </Frame>
      {dropping && (
        <ConfirmDialog
          title={`Delete ${dropping.name}?`}
          detail="Its map scans, competitor lists, keyword gaps, AI checks and reviews are deleted too. What they cost isn't refunded."
          confirmLabel="Delete"
          tone="danger"
          onConfirm={() => void drop(dropping)}
          onCancel={() => setDropping(null)}
        />
      )}
    </>
  );
}
