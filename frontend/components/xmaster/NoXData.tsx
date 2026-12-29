"use client";

import Link from "next/link";
import { KeyRound, Unplug } from "lucide-react";
import type { XDataView } from "@/lib/x/useXData";
import { Empty } from "./ui";

/** What a page that only live X data can fill shows without it: why, and where to turn it on. */
export function NoXData({ off }: { off: Extract<XDataView, { on: false }> }) {
  return (
    <Empty
      title="Live X data is off"
      icon={Unplug}
      action={
        <Link href="/settings/keys" className="rn-btn">
          <KeyRound aria-hidden /> Open API keys
        </Link>
      }
    >
      {off.why} What it costs, and X&apos;s rules for it, are in <span className="font-mono [overflow-wrap:anywhere]">{off.guide}</span>.
    </Empty>
  );
}
