"use client";

import { Suspense } from "react";
import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";

/**
 * /dashboard/planner — month, week and day boards (components/planner/PlannerApp).
 *
 * Client-only, like /flow/[seq]: the board pulls in @xyflow/react and, when a note or document
 * is opened, BlockNote — both touch `document` at module scope and are far too heavy for any
 * other route. The Suspense boundary is what useSearchParams needs.
 */

function Loading() {
  return (
    <div role="status" className="fixed inset-0 z-[60] flex items-center justify-center gap-2 bg-bg text-xs text-ink2">
      <Loader2 aria-hidden className="h-4 w-4 animate-spin text-acc motion-reduce:animate-none" /> Opening the planner…
    </div>
  );
}

const PlannerApp = dynamic(() => import("@/components/planner/PlannerApp").then((m) => m.PlannerApp), {
  ssr: false,
  loading: Loading,
});

export default function PlannerPage() {
  return (
    <Suspense fallback={<Loading />}>
      <PlannerApp />
    </Suspense>
  );
}
