"use client";

import Link from "next/link";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { AutolinkNotice } from "./autolinkCopy";
import { TEXT_BUTTON } from "./parts";

const MARK = { ok: ["ok", "Done"], info: ["off", "Note"], warn: ["mid", "Check"], error: ["bad", "Problem"] } as const;

/** One line under AI Auto-Link's toolbar: what a run did, or what to fix before it can. */
export function NoticeBar({ notice }: { notice: AutolinkNotice }) {
  const [tone, word] = MARK[notice.tone];
  return (
    <div role={notice.tone === "error" ? "alert" : "status"} className="flex items-start gap-2.5 border-b border-line bg-sunk px-4 py-2 text-xs leading-[18px]">
      <StatusMark tone={tone} className="shrink-0 font-medium">
        {word}
      </StatusMark>
      <p className="min-w-0 flex-1 text-ink2 [overflow-wrap:anywhere]">
        {/* A model's own error can be part of it. */}
        <SiteText untrusted>{notice.text}</SiteText>
        {notice.action && (
          <>
            {" "}
            <Link href={notice.action.href} prefetch={false} className={TEXT_BUTTON}>
              {notice.action.label}
            </Link>
          </>
        )}
      </p>
    </div>
  );
}
