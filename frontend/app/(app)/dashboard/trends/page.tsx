import { Suspense } from "react";
import { TrendsView } from "@/components/dashboard/TrendsView";

/**
 * /dashboard/trends — thin shell around the client view.
 *
 * The Suspense boundary is what lets the rest of the app shell stream in while the
 * (large) trends bundle loads.
 */

export default function TrendsPage() {
  return (
    <Suspense>
      <TrendsView />
    </Suspense>
  );
}
