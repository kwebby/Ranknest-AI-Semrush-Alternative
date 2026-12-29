"use client";

/**
 * Keywords scanned on the map where this business is outside the top 3 at most points while others hold
 * them. Free: read from the latest scans.
 */

import Link from "next/link";
import { Grid3x3 } from "lucide-react";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { MapPackGap } from "@/lib/local/gaps/known";
import { FollowButton } from "../ai/Results";
import { businessHref } from "../LocalShell";
import { Card, CardHead, LINK, timeAgo } from "../ui";

export function MapPackGaps({
  gaps,
  scans,
  businessId,
  watched,
  onFollow,
}: {
  gaps: MapPackGap[];
  scans: { keyword: string; at: string; points: number }[];
  businessId: string;
  /** The competitors the business follows (cids): who outranks you can be followed from here. */
  watched: string[];
  onFollow: (cid: string) => void;
}) {
  const grid = businessHref(businessId, "grid");
  return (
    <Card as="section" padded={false} aria-labelledby="pack-head">
      <CardHead id="pack-head" title="On the map: where others hold the top 3">
        <span className="text-[11px] text-ink2">
          {scans.length ? `From your latest scan of ${scans.length} keyword${scans.length === 1 ? "" : "s"}. Free.` : "From your map scans. Free."}
        </span>
      </CardHead>
      {!scans.length ? (
        <p className="px-4 py-3 leading-[18px] text-ink2">
          No map scan yet.{" "}
          <Link href={grid} className={LINK}>
            Scan a keyword on the map
          </Link>{" "}
          to see where competitors take the top 3 from you.
        </p>
      ) : !gaps.length ? (
        <p className="flex items-center gap-2 px-4 py-3 text-ink2">
          <StatusMark tone="ok">None</StatusMark>
          You&apos;re in the top 3 at half the points or more on every keyword scanned.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="rn-tbl min-w-[640px]">
            <thead>
              <tr>
                <th scope="col">Keyword</th>
                <th scope="col">You in the top 3</th>
                <th scope="col" className="text-right">Points outside</th>
                <th scope="col">Who holds the top 3 there</th>
                <th scope="col" className="text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {gaps.map((g) => {
                const pct = Math.round(g.solv * 100);
                return (
                  <tr key={g.runId}>
                    <td>
                      <span className="font-medium">{g.keyword}</span>
                      <div className="text-[11px] text-ink2">Scanned {timeAgo(g.at)}</div>
                    </td>
                    <td>
                      <StatusMark tone={pct >= 25 ? "mid" : "bad"}>{pct}% of points</StatusMark>
                    </td>
                    <td className="text-right tabular-nums">
                      {g.outside} of {g.points}
                    </td>
                    <td>
                      <ul className="flex flex-col gap-0.5">
                        {g.holders.map((h) => (
                          <li key={h.cid} className="flex min-w-0 items-center gap-1.5">
                            {h.domain && <SiteIcon site={h.domain} size={14} untrusted />}
                            <span className="truncate">{h.name}</span>
                            <span className="shrink-0 text-[11px] text-ink2 tabular-nums">at {h.points}</span>
                            <FollowButton name={h.name} on={watched.includes(h.cid)} onClick={() => onFollow(h.cid)} />
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td className="text-right">
                      <Link href={businessHref(businessId, "grid", { keyword: g.keyword })} className="rn-btn rn-btn-sm rn-btn-quiet">
                        <Grid3x3 className="size-3.5" aria-hidden /> Open the map
                        <span className="sr-only"> for {g.keyword}</span>
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
