import type { Metadata } from "next";
import { EnginesReport } from "@/components/reports/engines/EnginesReport";

/** /reports/search-engines — Google and Bing side by side: share, positions, pages and what only one shows. */

export const metadata: Metadata = { title: "Google vs Bing" };

export default function SearchEnginesPage() {
  return <EnginesReport />;
}
