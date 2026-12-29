import { Suspense } from "react";
import { AuditView } from "@/components/audit/AuditView";

/**
 * /seo/audit — Site Audits: Run Audit and its progress on top, every saved run of the selected
 * property's Brain below as cards. Each card opens /seo/audit/<id>.
 *
 * The Suspense boundary is for `?rerun=<runId>` (Re-run on a saved report: fills in that run's
 * domain and settings, never crawls by itself), which the view reads with useSearchParams;
 * everything else it drives from the selected GSC property.
 */
export default function AuditPage() {
  return (
    <Suspense fallback={null}>
      <AuditView />
    </Suspense>
  );
}
