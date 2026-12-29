// Stands in for lib/ai/provider (see ../run.mjs): an AI model whose answers each test writes.
import type { ChatMessage } from "@/lib/ai/provider";

type Reply = (system: string, user: string) => unknown;
let reply: Reply | null = null;

/** Turns the AI model on with these answers, or off with null. */
export const setAi = (next: Reply | null): void => void (reply = next);

export const aiConfigured = async (): Promise<boolean> => reply != null;

export async function complete(messages: ChatMessage[]): Promise<string | null> {
  if (!reply) throw new Error("not_configured");
  const [system, user] = messages.map((m) => String(m.content));
  return JSON.stringify(reply(system, user));
}
