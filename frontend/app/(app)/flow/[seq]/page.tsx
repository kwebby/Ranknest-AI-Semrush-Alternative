"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { FileX2, Loader2 } from "lucide-react";
import { Frame } from "@/components/v2/Frame";

/**
 * /flow/[seq] — the node canvas for one document.
 *
 * FlowApp is loaded client-only: it pulls in @xyflow/react and the BlockNote
 * editor, both of which touch `document` at module scope and are far too heavy
 * to ship on any other route.
 */

const FlowApp = dynamic(() => import("@/components/flow/FlowApp").then((m) => m.FlowApp), {
  ssr: false,
  loading: () => (
    <div role="status" className="fixed inset-0 z-[60] flex items-center justify-center gap-2 bg-bg text-xs text-ink2">
      <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" /> Opening AI Flow…
    </div>
  ),
});

export default function FlowSeqPage() {
  const params = useParams();
  const seq = Number(params?.seq);
  if (Number.isSafeInteger(seq) && seq > 0) return <FlowApp seq={seq} />;
  // Not a document's number, such as a mistyped address. FlowApp says the same about a deleted document.
  return (
    <Frame title="AI Flow">
      <div role="alert" className="mx-auto mt-16 flex max-w-sm flex-col items-center gap-2 text-center text-xs">
        <FileX2 aria-hidden className="h-7 w-7 text-ink3" />
        <h2 className="text-sm font-semibold text-ink">This document isn’t here</h2>
        <p className="leading-[18px] text-ink2">It may have been deleted. Your other documents are in the list.</p>
        <Link href="/flow" className="rn-btn mt-2">
          Documents
        </Link>
      </div>
    </Frame>
  );
}
