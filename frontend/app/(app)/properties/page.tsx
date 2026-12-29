import { Suspense } from "react";
import { PropertiesView } from "@/components/properties/PropertiesView";

/**
 * /properties — Google Search Console connections.
 *
 * Suspense: the view reads ?view= (useSearchParams).
 */
export default function PropertiesPage() {
  return (
    <Suspense>
      <PropertiesView />
    </Suspense>
  );
}
