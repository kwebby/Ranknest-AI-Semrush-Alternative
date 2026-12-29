import { SampleAuditPage } from "@/components/audit/AuditReportPage";

/**
 * /seo/audit/sample — the built-in demo report, linked from the empty Site Audits page so a
 * user can see what an audit gives before crawling anything. Nothing here is saved.
 */
export default function SampleAuditRoute() {
  return <SampleAuditPage />;
}
