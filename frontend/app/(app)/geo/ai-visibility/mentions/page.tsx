import type { Metadata } from "next";
import { Suspense } from "react";
import { MentionsPage } from "@/components/aivis/track/MentionsPage";

export const metadata: Metadata = { title: "AI Visibility — Mentions" };
export const dynamic = "force-dynamic";

/**
 * GEO → AI Visibility → Mentions: every prompt where AI cites or names the site, from the AI mentions
 * database and the user's own keyword checks. Every paid step asks first with its price.
 */
export default function Page() {
  return (
    <Suspense fallback={null}>
      <MentionsPage />
    </Suspense>
  );
}
