import type { Metadata } from "next";
import { Suspense } from "react";
import { ProfilesPage } from "@/components/xmaster/ProfilesPage";

export const metadata: Metadata = {
  title: "X Master",
  description: "Index X accounts, score drafts against a fitted virality model, and plan posts.",
};

export const dynamic = "force-dynamic";

export default function Page() {
  // The page reads its own address (useSearchParams), which needs a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <ProfilesPage />
    </Suspense>
  );
}
