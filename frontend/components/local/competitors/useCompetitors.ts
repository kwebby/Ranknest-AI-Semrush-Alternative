"use client";

import { useCallback, useEffect, useState } from "react";
import type { CompetitorScan, CompetitorStat, NeighboursData } from "@/lib/local/grid/types";
import { kmBetween } from "@/lib/local/place";
import type { LocalBusiness, LocalRun, Place } from "@/lib/local/types";

/** A place on the competitors map: seen in scans, found by a nearby search, or both. */
export interface Competitor {
  place: Place;
  /** Seen in any of your scans. */
  scanned: boolean;
  /** Found by a nearby-businesses search. */
  nearby: boolean;
  watched: boolean;
  km: number | null;
  /** Its metrics in the chosen keyword's latest scan, when it was seen there. */
  stat: CompetitorStat | null;
}

/** Everything the competitors page shows: the scans' places and metrics, the nearby search, and which profiles were bought. */
export function useCompetitors(business: LocalBusiness) {
  const [scans, setScans] = useState<CompetitorScan[] | null>(null);
  /** Each keyword's scans, newest first, for the timeline. */
  const [history, setHistory] = useState<Record<string, CompetitorScan[]>>({});
  const [places, setPlaces] = useState<Record<string, Place>>({});
  const [neighbours, setNeighbours] = useState<LocalRun<NeighboursData> | null>(null);
  const [checked, setChecked] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    const id = encodeURIComponent(business.id);
    try {
      const [a, b, c] = await Promise.all([
        fetch(`/api/local/grid/competitors?business=${id}`, { cache: "no-store" }).then((r) => r.json() as Promise<{ scans?: CompetitorScan[]; places?: Record<string, Place>; history?: Record<string, CompetitorScan[]>; error?: string }>),
        fetch(`/api/local/neighbours?business=${id}`, { cache: "no-store" }).then((r) => r.json() as Promise<{ run?: LocalRun<NeighboursData> | null }>),
        fetch(`/api/local/info?business=${id}`, { cache: "no-store" }).then((r) => r.json() as Promise<{ checked?: Record<string, string> }>),
      ]);
      if (a.error) throw new Error(a.error);
      setScans(a.scans ?? []);
      setHistory(a.history ?? {});
      setPlaces(a.places ?? {});
      setNeighbours(b.run ?? null);
      setChecked(c.checked ?? {});
      setProblem(null);
    } catch (err) {
      setProblem((err as Error).message);
      setScans((s) => s ?? []);
    }
  }, [business.id]);

  useEffect(() => {
    void load();
  }, [load]);

  return { scans, history, places, neighbours, setNeighbours, checked, setChecked, problem, reload: load };
}

export function competitorsOf(business: LocalBusiness, scan: CompetitorScan | null, places: Record<string, Place>, neighbours: NeighboursData | null): Competitor[] {
  const byCid = new Map<string, Competitor>();
  const here = business.lat !== null && business.lng !== null ? { lat: business.lat, lng: business.lng } : null;
  const km = (p: Place) => (here && p.lat !== null && p.lng !== null ? kmBetween(here, { lat: p.lat, lng: p.lng }) : null);
  const stats = new Map((scan?.stats ?? []).map((s) => [s.cid, s]));
  for (const [cid, place] of Object.entries(places)) {
    if (cid === business.cid) continue;
    byCid.set(cid, { place, scanned: true, nearby: false, watched: business.watched.includes(cid), km: km(place), stat: stats.get(cid) ?? null });
  }
  for (const place of neighbours?.places ?? []) {
    if (place.cid === business.cid) continue;
    const was = byCid.get(place.cid);
    if (was) was.nearby = true;
    else byCid.set(place.cid, { place, scanned: false, nearby: true, watched: business.watched.includes(place.cid), km: km(place), stat: null });
  }
  return [...byCid.values()].sort(
    (a, b) => (a.stat?.atrp ?? 99) - (b.stat?.atrp ?? 99) || (b.stat?.top3 ?? 0) - (a.stat?.top3 ?? 0) || (a.km ?? 999) - (b.km ?? 999) || a.place.name.localeCompare(b.place.name),
  );
}

/**
 * The map's span, east–west and north–south: far enough to show most competitors (90%), at least the
 * grid, at most 30 km.
 */
export function spanFor(list: Competitor[], here: { lat: number; lng: number } | null, radiusKm: number | null): { x: number; y: number } {
  const p90 = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * 0.9))] : 0);
  const at = here ? list.flatMap((c) => (c.place.lat === null || c.place.lng === null ? [] : [c.place])) : [];
  const cos = here ? Math.cos((here.lat * Math.PI) / 180) : 1;
  const ew = at.map((p) => Math.abs(p.lng! - here!.lng) * 111.32 * cos), ns = at.map((p) => Math.abs(p.lat! - here!.lat) * 111.32);
  const fitOf = (far: number) => Math.min(30, Math.max(1.2, radiusKm ?? 0, far) * 1.1);
  return { x: fitOf(p90(ew)), y: fitOf(p90(ns)) };
}
