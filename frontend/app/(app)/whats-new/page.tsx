import { Suspense } from "react";
import type { Metadata } from "next";
import { WhatsNewView } from "@/components/dashboard/WhatsNewView";

/** /whats-new: the release notes, newest first (components/dashboard/WhatsNewView). */

export const metadata: Metadata = { title: "What's New" };

export default function WhatsNewPage() {
  // WhatsNewView reads its view from the address, which needs a Suspense boundary.
  return (
    <Suspense>
      <WhatsNewView />
    </Suspense>
  );
}
