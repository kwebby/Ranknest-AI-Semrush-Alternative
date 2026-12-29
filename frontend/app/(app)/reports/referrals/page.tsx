import { SourceTrafficReport } from "@/components/data/SourceTrafficReport";

/** /reports/referrals — GA4 sessions referred by other websites. */
export default function ReferralsPage() {
  return <SourceTrafficReport kind="referral" />;
}
