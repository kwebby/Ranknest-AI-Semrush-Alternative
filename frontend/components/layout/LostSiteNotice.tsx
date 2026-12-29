"use client";

import Link from "next/link";
import { X } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Site } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { siteName } from "@/lib/siteData";

/**
 * Says so when the picker had to move off the user's site (access lost, or another Google
 * account), because everything they do next is for the site it moved to. It floats under the tabs,
 * like the restored backup's notice (components/settings/BackupNotices), and beneath that one.
 */
export function LostSiteNotice() {
  const { lostSite, selected, dismissLostSite } = useProperty();
  if (!lostSite) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[var(--float-top,52px)] z-[69] flex justify-center px-4 print:hidden">
      <div role="status" className="rn-dialog pointer-events-auto flex w-full max-w-xl items-start gap-2.5 p-4 text-xs leading-[18px]">
        <StatusMark tone="mid" className="mt-[3px] shrink-0 leading-none">
          <span className="sr-only">Check:</span>
        </StatusMark>
        <p className="min-w-0 flex-1 text-ink2 [overflow-wrap:anywhere]">
          <Site site={siteName(lostSite)} size={14} className="font-semibold text-ink">
            {siteName(lostSite)}
          </Site>
          {" isn't connected to this Google account any more. "}
          {selected ? (
            <>
              {"You're now working on "}
              <Site site={siteName(selected.siteUrl)} size={14} className="font-semibold text-ink">
                {siteName(selected.siteUrl)}
              </Site>
              {". "}
            </>
          ) : (
            "No other site is connected. "
          )}
          {`Anything saved for ${siteName(lostSite)} is still here. `}
          <Link href="/properties" className="rounded-sm font-medium text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc">
            Reconnect it under Properties
          </Link>
        </p>
        <button type="button" onClick={dismissLostSite} aria-label="Close this message" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
          <X aria-hidden />
        </button>
      </div>
    </div>
  );
}
