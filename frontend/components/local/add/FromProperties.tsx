"use client";

/**
 * Adding a business from one of the user's sites. Pick a Search Console site (with its Analytics
 * property when one measures it); the app reads, for free, what it already knows about the business
 * behind it (brand names from Brand Voice, the Knowledge Base and the site's own searches; towns from
 * addresses on its pages) and starts the Maps search with them. The search is still the paid one, with
 * its price first. Results whose website is the site come first, and the business is added to THAT
 * site. When that isn't the sidebar's site, the user is asked whether to switch the sidebar to it: the
 * sidebar never changes by itself.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, BarChart3, Globe } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { LocalBusiness } from "@/lib/local/types";
import { HINT_SOURCE_WORD, type Hint, type PropertyHints } from "@/lib/local/website";
import { rememberBusiness } from "../current";
import { businessHref } from "../href";
import { Busy, Button, Empty, FOCUS, LINK, Notice } from "../ui";
import { MapsSearch } from "./MapsSearch";

interface SiteRow {
  siteUrl: string;
  displayName: string;
  host: string | null;
  ga: { id: string; displayName: string } | null;
}
interface SiteList {
  connected: boolean;
  properties: SiteRow[];
  analytics: { ok: true } | { ok: false; reason: string; message: string } | null;
  message?: string;
}

function Chips({ label, hints, onPick }: { label: string; hints: Hint[]; onPick: (text: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="w-[72px] shrink-0 text-ink2">{label}</span>
      {hints.map((h) => (
        <button key={`${h.from}-${h.text}`} type="button" className={`rn-chip ${FOCUS}`} title={`From ${HINT_SOURCE_WORD[h.from]}. Put it in the search.`} onClick={() => onPick(h.text)}>
          {h.text}
          <span className="text-ink3">· {HINT_SOURCE_WORD[h.from]}</span>
        </button>
      ))}
    </div>
  );
}

/** After adding to a site that isn't the sidebar's: switch the sidebar to it, or stay. */
function SwitchPrompt({ business, site, current, onStay }: { business: LocalBusiness; site: SiteRow; current: string; onStay: () => void }) {
  const { select } = useProperty();
  const router = useRouter();
  const open = useRef<HTMLButtonElement>(null);
  useEffect(() => open.current?.focus(), []);
  return (
    <section aria-label="Added to another site" className="flex flex-col gap-2 rounded-lg border border-line2 bg-raise px-3.5 py-3">
      <p className="text-ink" role="status">
        <StatusMark tone="ok" className="mr-2 align-[-2px]">Added</StatusMark>
        <span className="font-medium">{business.name}</span> is now a business of{" "}
        <span className="inline-flex items-center gap-1 align-[-3px] font-medium">
          <SiteIcon site={site.host} />
          {site.displayName}
        </span>
        .
      </p>
      <p className="text-ink2">
        The sidebar is on {current}, and the Local tools work on the sidebar&apos;s site. Switch the sidebar to {site.displayName} to work on {business.name}? Nothing changes until you choose.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onStay}>Stay on {current}</Button>
        <button
          ref={open}
          type="button"
          className="rn-btn rn-btn-pri"
          onClick={() => {
            rememberBusiness(site.siteUrl, business.id);
            select(site.siteUrl);
            router.push(businessHref(business.id));
          }}
        >
          Switch to {site.displayName} and open it
        </button>
      </div>
    </section>
  );
}

export function FromProperties({ current, onAdded, onStayed }: { current: string; onAdded: (b: LocalBusiness) => void; onStayed: () => void }) {
  const [list, setList] = useState<SiteList | null>(null);
  const [picked, setPicked] = useState<SiteRow | null>(null);
  const [hints, setHints] = useState<PropertyHints | null>(null);
  const [hintsProblem, setHintsProblem] = useState<string | null>(null);
  const [have, setHave] = useState<Map<string, LocalBusiness>>(new Map());
  const [query, setQuery] = useState("");
  const [added, setAdded] = useState<LocalBusiness | null>(null);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/local/properties", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: SiteList) => live && setList({ connected: !!j.connected, properties: j.properties ?? [], analytics: j.analytics ?? null, message: j.message }))
      .catch((err: Error) => live && setList({ connected: false, properties: [], analytics: null, message: err.message }));
    return () => {
      live = false;
    };
  }, []);

  const pick = useCallback((site: SiteRow) => {
    setPicked(site);
    setHints(null);
    setHintsProblem(null);
    setAdded(null);
    setQuery("");
    const q = encodeURIComponent(site.siteUrl);
    fetch(`/api/local/properties/hints?property=${q}`, { cache: "no-store" })
      .then(async (r) => {
        const j = (await r.json()) as PropertyHints & { message?: string };
        if (!r.ok) throw new Error(j.message ?? "Couldn't read what the app knows about this site.");
        setHints(j);
        setQuery(j.query);
      })
      .catch((err: Error) => {
        setHintsProblem(err.message);
        setHints({ property: site.siteUrl, host: site.host, brands: [], towns: [], country: null, query: "" });
      });
    fetch(`/api/local/businesses?property=${q}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { businesses?: LocalBusiness[] }) => setHave(new Map((j.businesses ?? []).map((b) => [b.cid, b]))))
      .catch(() => setHave(new Map()));
  }, []);

  // The search box gets the keyboard once the hints are in.
  useEffect(() => {
    if (hints) field.current?.focus();
  }, [hints]);

  const site = useMemo(() => ({ host: picked?.host ?? null, brands: hints?.brands.map((b) => b.text) ?? [] }), [picked, hints]);
  const currentName = list?.properties.find((p) => p.siteUrl === current)?.displayName ?? current;

  if (!list) return <Busy>Loading your sites…</Busy>;
  if (!list.properties.length) {
    return (
      <Empty icon={Globe} title={list.connected ? "No sites in Search Console" : "Connect Search Console first"} action={<Link href="/properties" className="rn-btn">Open Properties</Link>}>
        {list.message ?? (list.connected ? "Your Google account has no verified Search Console sites to start from." : "Your sites come from Search Console. Connect Google on the Properties page, then pick one here.")}
      </Empty>
    );
  }

  if (added && picked) {
    return (
      <SwitchPrompt
        business={added}
        site={picked}
        current={currentName}
        onStay={() => {
          setAdded(null);
          setPicked(null);
          onStayed();
        }}
      />
    );
  }

  if (!picked) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-ink2">Pick the site the business belongs to. What the app already knows about it fills in the search, for free.</p>
        {list.analytics && !list.analytics.ok && <Notice>{`Analytics: ${list.analytics.message}`}</Notice>}
        <ul className="flex flex-col gap-1.5" aria-label="Your sites">
          {list.properties.map((p) => (
            <li key={p.siteUrl} className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-panel px-3 py-2">
              <SiteIcon site={p.host} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-ink">{p.displayName}</div>
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-ink2">
                  <span>Search Console</span>
                  {p.ga ? (
                    <span className="inline-flex items-center gap-1">
                      <BarChart3 className="size-3 shrink-0" aria-hidden /> Analytics: {p.ga.displayName}
                    </span>
                  ) : (
                    <span className="text-ink3">No Analytics property</span>
                  )}
                </div>
              </div>
              {p.siteUrl === current && <span className="rn-tag" title="The site chosen in the sidebar">In the sidebar</span>}
              <Button size="sm" variant={p.siteUrl === current ? "primary" : "ghost"} onClick={() => pick(p)}>
                Use this site
              </Button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="quiet" onClick={() => setPicked(null)}>
          <ArrowLeft className="size-3.5" aria-hidden /> All sites
        </Button>
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ink">
          <SiteIcon site={picked.host} /> <span className="truncate">{picked.displayName}</span>
        </span>
        {picked.ga && <span className="text-ink2">· Analytics: {picked.ga.displayName}</span>}
        {picked.siteUrl !== current && <span className="text-ink2">· not the sidebar&apos;s site ({currentName})</span>}
      </div>
      {!hints ? (
        <Busy>Reading what the app knows about {picked.displayName}…</Busy>
      ) : (
        <>
          <section aria-label="What the app knows about this site" className="flex flex-col gap-1.5 rounded-lg border border-line bg-sunk px-3 py-2.5">
            <h3 className="font-semibold text-ink">Found on your site (free)</h3>
            {hintsProblem && <Notice tone="bad">{hintsProblem}</Notice>}
            {hints.brands.length ? <Chips label="Names" hints={hints.brands} onPick={(t) => setQuery((q) => (hints.towns[0] && !t.includes(hints.towns[0].text) ? `${t} ${hints.towns[0].text}` : t) || q)} /> : <p className="text-ink2">No brand name found. Type the business&apos;s name as Google shows it.</p>}
            {hints.towns.length ? (
              <Chips label="Towns" hints={hints.towns} onPick={(t) => setQuery((q) => (q.toLowerCase().includes(t.toLowerCase()) ? q : `${q} ${t}`.trim()))} />
            ) : (
              <p className="text-ink2">No address found on the site&apos;s pages in the Knowledge Base. Add the town to the search.</p>
            )}
          </section>
          <MapsSearch
            ref={field}
            property={picked.siteUrl}
            site={site}
            have={have}
            sort
            query={query}
            onQuery={setQuery}
            initialCountry={hints.country}
            hint={`Places whose website is ${picked.host ?? picked.displayName} come first, marked "Matches your site". The business is added to ${picked.displayName}.`}
            onAdded={(b) => {
              if (b.property === current) onAdded(b);
              else setAdded(b);
            }}
          />
          {!hints.brands.length && !hints.towns.length && (
            <p className="text-[11px] text-ink2">
              Tip: build the site&apos;s <Link href="/brand-voice" className={LINK}>Brand Voice</Link> or <Link href="/kb" className={LINK}>Knowledge Base</Link> and its name and address are filled in here.
            </p>
          )}
        </>
      )}
    </div>
  );
}
