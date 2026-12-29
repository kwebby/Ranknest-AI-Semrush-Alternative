import { Suspense } from "react";
import type { Metadata } from "next";
import { AiHome } from "@/components/dashboard/AiHome";

/**
 * /dashboard — the AI home: the assistant, one prompt box that hands off to AI chat, what AI chat
 * can do, and today's AI Insights for the property in the sidebar (components/dashboard/AiHome).
 *
 * A thin page over a client view. The Search Console metrics that used to live here moved to
 * /dashboard/performance.
 */

export const metadata: Metadata = { title: "Dashboard" };

export default function DashboardPage() {
  // AiHome reads its view from the address, which needs a Suspense boundary.
  return (
    <Suspense>
      <AiHome />
    </Suspense>
  );
}
