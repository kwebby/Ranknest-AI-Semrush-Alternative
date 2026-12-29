import type { Metadata } from "next";
import { Suspense } from "react";
import { BusinessesPage } from "@/components/local/BusinessesPage";

export const metadata: Metadata = { title: "Local Business", description: "Map grid rankings, competitors, keyword gaps, local AI answers and reviews for your Google Maps listings." };
export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <BusinessesPage />
    </Suspense>
  );
}
