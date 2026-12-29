import { KnowledgeBaseView } from "@/components/kb/KnowledgeBaseView";

/**
 * /kb — the per-property RAG index the AI chat and tools ground answers on.
 *
 * force-dynamic because the
 * page reads live Postgres-backed index stats; a prerendered shell would be stale.
 */
export const dynamic = "force-dynamic";

export default function KnowledgeBasePage() {
  return <KnowledgeBaseView />;
}
