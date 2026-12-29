"use client";

/**
 * Adding a business, two ways: search Google Maps by name and town (the way it always was), or start from
 * one of the user's sites ("From your properties"), which fills in the search from what the app already
 * knows about it. Either way the Maps search is the paid one, with its price first, and picking a result
 * is free.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Globe, Search } from "lucide-react";
import { Segmented } from "@/components/v2/Segmented";
import type { LocalBusiness } from "@/lib/local/types";
import { hostOfProperty } from "@/lib/local/website";
import { Card } from "../ui";
import { FromProperties } from "./FromProperties";
import { MapsSearch } from "./MapsSearch";

type Way = "search" | "properties";
const WAYS = [
  { value: "search" as const, label: "Search Google Maps", icon: Search },
  { value: "properties" as const, label: "From your properties", icon: Globe },
];

export function AddBusiness({
  property,
  have,
  onAdded,
  onStayed,
  focus = false,
}: {
  /** The sidebar's site: the plain search adds to it. */
  property: string;
  have: Map<string, LocalBusiness>;
  /** A business added to the sidebar's site. */
  onAdded: (b: LocalBusiness) => void;
  /** A business added to another site, and the user chose to stay on the sidebar's. */
  onStayed: () => void;
  /** Put the keyboard in the first field when it opens. */
  focus?: boolean;
}) {
  const [way, setWay] = useState<Way>("search");
  const field = useRef<HTMLInputElement>(null);
  const site = useMemo(() => ({ host: hostOfProperty(property), brands: [] as string[] }), [property]);

  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);

  return (
    <Card as="section" aria-label="Add a business" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_320px]">
          <h2 className="text-[13px] font-semibold text-ink">Add your business</h2>
          <p className="text-ink2">
            {way === "search"
              ? "Search Google Maps by name and town, then pick the right one. Competitors are found for you later, from your scans."
              : "Start from one of your sites: its name and town fill in the Maps search, and its Search Console and Analytics data come with the business."}
          </p>
        </div>
        <Segmented label="How to find it" options={WAYS} value={way} onChange={setWay} />
      </div>
      {way === "search" ? (
        <MapsSearch ref={field} property={property} site={site} have={have} onAdded={onAdded} />
      ) : (
        <FromProperties current={property} onAdded={onAdded} onStayed={onStayed} />
      )}
    </Card>
  );
}
