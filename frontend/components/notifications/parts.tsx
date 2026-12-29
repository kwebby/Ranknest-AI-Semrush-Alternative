import { BellRing } from "lucide-react";
import { Site, SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { siteLabel, type NotificationRecord } from "@/lib/schedule/types";
import { ago, kindLabel } from "./logic";

/**
 * What a notification says. The strip and the bell's list both show this. `compact` is three lines at
 * most: one for what it is, and two for the title and text together.
 */
export function NotificationText({ n, now, compact = false }: { n: NotificationRecord; now: number; compact?: boolean }) {
  return (
    <>
      <p className={`flex min-w-0 items-center gap-x-2.5 gap-y-0.5 text-[11px] leading-4 text-ink2 ${compact ? "h-4 overflow-hidden" : "flex-wrap"}`}>
        {n.kind === "reminder" ? (
          <span className="inline-flex items-center gap-[7px] whitespace-nowrap text-ink">
            <BellRing aria-hidden className="size-3 shrink-0" />
            {kindLabel(n)}
          </span>
        ) : (
          <StatusMark tone={n.tone === "error" ? "bad" : n.tone === "success" ? "ok" : "mid"} className="text-ink">
            {kindLabel(n)}
          </StatusMark>
        )}
        {n.property && <Site site={siteLabel(n.property)} size={14} />}
        <span className="whitespace-nowrap text-ink3">{ago(n.dueAt, now)}</span>
      </p>
      {/* A note, or a site's own words, can end up in these, so they only use icons the app already has. */}
      <p className={`line-clamp-2 text-xs font-medium text-ink [overflow-wrap:anywhere] ${compact ? "leading-4" : ""}`}>
        <SiteText untrusted>{n.title}</SiteText>
        {compact && n.body && (
          <span className="font-normal text-ink2">
            {" "}
            <SiteText untrusted>{n.body}</SiteText>
          </span>
        )}
      </p>
      {!compact && n.body && (
        <p className="line-clamp-3 text-xs text-ink2 [overflow-wrap:anywhere]">
          <SiteText untrusted>{n.body}</SiteText>
        </p>
      )}
    </>
  );
}

const BUTTON = "inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
export const PRIMARY = `${BUTTON} bg-acc font-semibold text-on-acc hover:brightness-110`;
export const OUTLINE = `${BUTTON} border border-line2 font-medium text-ink hover:bg-raise`;
export const QUIET = `${BUTTON} font-medium text-ink hover:bg-raise`;
