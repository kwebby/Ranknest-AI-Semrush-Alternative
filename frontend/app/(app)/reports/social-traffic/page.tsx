import { SourceTrafficReport } from "@/components/data/SourceTrafficReport";

/** /reports/social-traffic — GA4 sessions referred by social platforms. */
export default function SocialTrafficPage() {
  return <SourceTrafficReport kind="social" />;
}
