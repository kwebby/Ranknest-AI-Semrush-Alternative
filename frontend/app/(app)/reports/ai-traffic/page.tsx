import { SourceTrafficReport } from "@/components/data/SourceTrafficReport";

/** /reports/ai-traffic — GA4 sessions referred by AI assistants. */
export default function AiTrafficPage() {
  return <SourceTrafficReport kind="ai" />;
}
