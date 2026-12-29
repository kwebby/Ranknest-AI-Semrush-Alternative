import { AiChatView } from "@/components/aichat/AiChatView";

/**
 * /ai/chat — the RanknestAI assistant.
 *
 * `?c=<conversation id>` opens a saved chat; `?q=<prompt>&from=dashboard` is the dashboard prompt
 * box's hand-off, which starts a new chat with that message only when the prompt box marked it in
 * this tab first (components/aichat/handoff.ts) — any other `?q=` just fills the composer, since
 * a link from another site can reach this page too. AiChatView reads both and drops them from
 * the URL. The conversation and its server-side run live in ChatRunProvider (the app layout).
 *
 * force-dynamic: the view follows a live run and reads the user's saved provider/model, so there
 * is nothing worth prerendering at build time.
 */

export const dynamic = "force-dynamic";

export default function AiChatPage() {
  return <AiChatView />;
}
