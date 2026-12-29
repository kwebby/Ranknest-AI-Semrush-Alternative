"use client";

/**
 * The paid Google Maps search that finds a business (its price shows first), and picking the right result,
 * which is free. Results are matched against the site the business will belong to: one whose website is
 * that site is marked "Matches your site", one whose name carries the site's brand "Name matches your
 * brand". `sort` puts them first; the plain search keeps Google's order.
 */

import { forwardRef, useEffect, useMemo, useState } from "react";
import { MapPin, Plus, Search } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { LocalBusiness, Place } from "@/lib/local/types";
import { matchPlaces, type PlaceMatchKind } from "@/lib/local/website";
import { Button, Notice, PriceCard, Spinner, Stars, usePaid, usd } from "../ui";

type Country = { name: string; code: string };

let countriesOnce: Promise<Country[]> | null = null;
/** The Maps search's countries, asked once per page. */
function loadCountries(): Promise<Country[]> {
  countriesOnce ??= fetch("/api/locations")
    .then((r) => r.json())
    .then((j: { countries?: Country[] }) => j.countries ?? [])
    .catch(() => {
      countriesOnce = null;
      return [];
    });
  return countriesOnce;
}

export function MatchMark({ match }: { match: PlaceMatchKind }) {
  if (match === "domain") return <StatusMark tone="ok">Matches your site</StatusMark>;
  if (match === "name") return <StatusMark tone="mid">Name matches your brand</StatusMark>;
  return null;
}

export interface MapsSearchProps {
  /** The property the business is added to. */
  property: string;
  /** What results are matched against: the property's host and its brand names. */
  site: { host: string | null; brands: readonly string[] };
  /** Businesses already added to `property`, by cid. */
  have: Map<string, LocalBusiness>;
  onAdded: (b: LocalBusiness) => void;
  initialQuery?: string;
  /** The search text, when the caller keeps it (chips that fill it in). */
  query?: string;
  onQuery?: (query: string) => void;
  initialCountry?: string | null;
  /** Put matches first. */
  sort?: boolean;
  /** Words under the field. */
  hint?: string;
}

export const MapsSearch = forwardRef<HTMLInputElement, MapsSearchProps>(function MapsSearch(
  { property, site, have, onAdded, initialQuery = "", query: given, onQuery, initialCountry = null, sort = false, hint },
  field,
) {
  const [own, setOwn] = useState(initialQuery);
  const query = given ?? own;
  const setQuery = onQuery ?? setOwn;
  const [country, setCountry] = useState(initialCountry ?? "United States");
  const [countries, setCountries] = useState<Country[]>([]);
  const [found, setFound] = useState<{ places: Place[]; cost: number; estimated: boolean; location: string } | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const paid = usePaid((reply) => setFound({ places: (reply.places as Place[]) ?? [], cost: Number(reply.cost ?? 0), estimated: reply.estimated === true, location: String(reply.location ?? country) }));

  useEffect(() => {
    let live = true;
    void loadCountries().then((list) => live && setCountries(list));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (initialCountry) setCountry(initialCountry);
  }, [initialCountry]);

  const matched = useMemo(() => {
    if (!found) return [];
    const list = matchPlaces(found.places, site);
    return sort ? list : found.places.map((p) => list.find((m) => m.place === p)!);
  }, [found, site, sort]);
  const best = matched.filter((m) => m.match === "domain").length;

  async function add(place: Place) {
    if (adding) return;
    setAdding(place.cid);
    setProblem(null);
    try {
      const res = await fetch("/api/local/businesses", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ property, place, locationName: found?.location ?? country }) });
      const json = (await res.json()) as { business?: LocalBusiness; message?: string; error?: string };
      if (!res.ok || !json.business) throw new Error(json.message ?? json.error ?? "Couldn't add it.");
      onAdded(json.business);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setAdding(null);
    }
  }

  const options = countries.length ? countries : [{ name: country, code: "0" }];
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setFound(null);
          void paid.ask("/api/local/search", { query, location: country });
        }}
      >
        <label className="rn-label min-w-[240px] flex-[2_1_280px]">
          <span>Business name and town</span>
          <input ref={field} className="rn-in" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, then the town it's in" maxLength={200} />
        </label>
        <label className="rn-label min-w-[180px] flex-[1_1_200px]">
          <span>Country</span>
          <select className="rn-in" value={country} onChange={(e) => setCountry(e.target.value)}>
            {(options.some((c) => c.name === country) ? options : [{ name: country, code: "0" }, ...options]).map((c) => (
              <option key={`${c.code}-${c.name}`} value={c.name}>{c.name}</option>
            ))}
          </select>
        </label>
        <Button type="submit" variant="primary" disabled={query.trim().length < 2 || paid.busy !== null}>
          {paid.busy === "quote" ? <Spinner className="size-3.5" /> : <Search className="size-3.5" aria-hidden />} Find on Google Maps
        </Button>
      </form>
      {hint && <p className="-mt-1 text-[11px] text-ink2">{hint}</p>}
      <PriceCard paid={paid} what="Search" />
      {problem && <Notice tone="bad">{problem}</Notice>}
      {found && (
        <div className="flex flex-col gap-2">
          <p className="text-ink2" role="status">
            {found.places.length ? `${found.places.length} ${found.places.length === 1 ? "place" : "places"} found` : "Nothing found. Try the name as Google shows it, with the town."}
            {site.host && found.places.length ? (best ? `, ${best === 1 ? "one links" : `${best} link`} to ${site.host}` : `, none links to ${site.host}`) : ""} · cost {found.estimated ? "about " : ""}
            {usd(found.cost)}
          </p>
          <ul className="flex flex-col gap-1.5" aria-label="Places found">
            {matched.map(({ place: p, match }) => (
              <li key={p.cid} className={`flex flex-wrap items-center gap-3 rounded-md border bg-panel px-3 py-2 ${match === "domain" ? "border-line2" : "border-line"}`}>
                <MapPin className="size-4 shrink-0 text-ink2" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-ink">{p.name}</div>
                  <div className="text-ink2">{[p.category, p.address].filter(Boolean).join(" · ")}</div>
                </div>
                <MatchMark match={match} />
                <Stars rating={p.rating} reviews={p.reviews} />
                {p.domain && (
                  <span className="inline-flex items-center gap-1.5 text-ink2">
                    <SiteIcon site={p.domain} untrusted />
                    <span className="max-w-[180px] truncate">{p.domain}</span>
                  </span>
                )}
                {have.has(p.cid) ? (
                  <>
                    <span className="rn-tag">Added</span>
                    {/* Free: opening it again refreshes what Google shows and keeps its keywords. */}
                    <Button size="sm" disabled={adding !== null} onClick={() => void add(p)}>
                      {adding === p.cid ? <Spinner className="size-3.5" /> : null} Open
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="primary" disabled={adding !== null} onClick={() => void add(p)}>
                    {adding === p.cid ? <Spinner className="size-3.5" /> : <Plus className="size-3.5" aria-hidden />} This is mine
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
});
