"use client";

/**
 * One Local tool (Map grid, Competitors, …) as its own sidebar entry. It works on the property's current
 * business: the one in the address (?business=), else the one last opened for this property, else the
 * first. Changing it happens on the Businesses page, so there's still only one picker in the app.
 */

import { useEffect, useState, type ComponentType } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Store } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Frame } from "@/components/v2/Frame";
import type { LocalBusiness } from "@/lib/local/types";
import { AiPage } from "./AiPage";
import { CompetitorsPage } from "./CompetitorsPage";
import { GridPage } from "./GridPage";
import { KeywordsPage } from "./KeywordsPage";
import { OverviewPage } from "./OverviewPage";
import { ReviewsPage } from "./ReviewsPage";
import { TrackingPage } from "./TrackingPage";
import { Busy, Empty } from "./ui";
import { rememberBusiness, rememberedBusiness } from "./current";

const VIEWS = {
  overview: { title: "Overview", Page: OverviewPage },
  grid: { title: "Map grid", Page: GridPage },
  competitors: { title: "Competitors", Page: CompetitorsPage },
  keywords: { title: "Keyword gaps", Page: KeywordsPage },
  ai: { title: "AI visibility", Page: AiPage },
  reviews: { title: "Reviews", Page: ReviewsPage },
  tracking: { title: "Rank tracking", Page: TrackingPage },
} satisfies Record<string, { title: string; Page: ComponentType<{ id: string }> }>;

export type LocalView = keyof typeof VIEWS;

export function LocalTool({ view }: { view: LocalView }) {
  const { selected, loading: propLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  const asked = useSearchParams().get("business");
  const [list, setList] = useState<LocalBusiness[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!property) return;
    let live = true;
    setList(null);
    fetch(`/api/local/businesses?property=${encodeURIComponent(property)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { businesses?: LocalBusiness[]; error?: string }) => {
        if (!live) return;
        if (j.error) setProblem(j.error);
        setList(j.businesses ?? []);
      })
      .catch((err: Error) => live && (setProblem(err.message), setList([])));
    return () => {
      live = false;
    };
  }, [property]);

  const { title, Page } = VIEWS[view];
  const pick = list && (list.find((b) => b.id === asked) ?? list.find((b) => b.id === rememberedBusiness(property)) ?? list[0]);

  useEffect(() => {
    if (pick && property) rememberBusiness(property, pick.id);
  }, [pick, property]);

  if (pick) return <Page key={pick.id} id={pick.id} />;
  return (
    <Frame title={title}>
      {!property ? (
        propLoading ? <Busy>Loading…</Busy> : <Empty icon={Store} title="Choose a property first">Local businesses belong to a property. Pick one in the sidebar.</Empty>
      ) : list === null ? (
        <Busy>Loading…</Busy>
      ) : (
        <Empty icon={Store} title={problem ? "Couldn't load your businesses" : "Add your business first"} action={<Link href="/local" className="rn-btn rn-btn-pri">Add your business</Link>}>
          {problem ?? "Find it on Google Maps by name and town. Everything here works on it."}
        </Empty>
      )}
    </Frame>
  );
}
