import { Suspense } from "react";
import type { Metadata } from "next";
import { BingView } from "@/components/dashboard/bing/BingView";

/**
 * /dashboard/bing — Bing Webmaster Tools for the property in the sidebar: clicks and impressions,
 * queries and pages, crawl and index, Submit to Bing, and Copilot citations (AI Performance, imported).
 * The view is components/dashboard/bing/BingView; this page is the thin shell around it.
 */

export const metadata: Metadata = { title: "Bing performance" };

export default function BingPage() {
  // BingView reads its view from the address, which needs a Suspense boundary.
  return (
    <Suspense>
      <BingView />
    </Suspense>
  );
}
