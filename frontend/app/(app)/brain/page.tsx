import { BrainView } from "@/components/brain/BrainView";

/**
 * /brain — the living map of everything the user has done in the app.
 *
 * force-dynamic: the view is client-side and polls the local brain API; there is nothing
 * worth prerendering, and a static shell would bake an empty graph into the build.
 */

export const dynamic = "force-dynamic";

export default function BrainPage() {
  return <BrainView />;
}
