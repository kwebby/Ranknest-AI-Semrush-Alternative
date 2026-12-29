"use client";

import { useSearchParams } from "next/navigation";
import { AiVisibilityView } from "@/components/aivis/AiVisibilityView";
import { useTrack } from "./useTrack";

/**
 * Mentions: the AI mentions database report and "Get every mention", merged with what the user's own
 * keyword checks found. It follows the property picked in the sidebar and `?target=` (the shell's
 * chips), and asks first, with the price, before any paid run. Its questions join the tracked set from
 * Keywords → "Questions AI already answers".
 */
export function MentionsPage() {
  const track = useTrack();
  const params = useSearchParams();
  // ?tab=prompts: the Overview's headline opens the Prompts table.
  // ?q=: a search to open with (AI chat's "where am I mentioned for X?" links here).
  return <AiVisibilityView track={track} initialTab={params.get("tab")} initialQuery={params.get("q") ?? ""} />;
}
