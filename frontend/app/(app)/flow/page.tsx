import { FlowIndex } from "@/components/flow/FlowIndex";

/**
 * /flow — AI Flow document list.
 *
 * force-dynamic: the list comes from the local flow store, which changes on
 * every edit, so a prerendered shell would always be stale.
 */

export const dynamic = "force-dynamic";

export default function FlowPage() {
  return <FlowIndex />;
}
