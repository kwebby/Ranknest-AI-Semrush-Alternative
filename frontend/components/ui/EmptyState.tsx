import Link from "next/link";
import { Globe, Link2 } from "lucide-react";
import { Card } from "@/components/ui/Card";

/**
 * The "nothing to show yet" card every GSC-backed screen falls back to.
 *
 * Defaults to the connect-a-property pitch, but the dashboard also reuses it for
 * "no access to this property" and generic fetch failures by passing its own copy —
 * the CTA still points at /properties because switching property is the fix in
 * every one of those cases.
 */

export function EmptyState({
  title = "Connect Google Search Console",
  message = "No property connected yet. Authorize RanknestAI to load your real Search Console data — clicks, impressions, CTR & position.",
}: {
  title?: string;
  message?: string;
}) {
  return (
    <Card className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-line2 text-ink2">
        <Globe className="h-4 w-4" />
      </span>
      <div>
        <h2 className="text-[14px] font-semibold leading-5 text-ink">{title}</h2>
        <p className="mt-1 max-w-[60ch] text-xs leading-[18px] text-ink2">{message}</p>
      </div>
      <Link
        href="/properties"
        className="rn-btn rn-btn-pri"
      >
        <Link2 /> Connect a property
      </Link>
    </Card>
  );
}
