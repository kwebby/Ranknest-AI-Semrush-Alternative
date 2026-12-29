import { SavedAuditPage } from "@/components/audit/AuditReportPage";

/**
 * /seo/audit/<id> — one saved audit run: the full report with its tabs, plus a client report,
 * the CSV pack, export, Re-run and delete. The Brain links each audit it remembers here.
 *
 * A thin server component: the run is read client-side (GET /api/audit/runs/<id>) because it
 * follows the property selected in the header, which lives in the browser.
 */
export default async function SavedAuditRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SavedAuditPage id={id} />;
}
