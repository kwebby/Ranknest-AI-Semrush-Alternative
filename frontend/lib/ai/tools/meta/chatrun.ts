/**
 * Catalog entries for the "chatrun" tool family — the chat run itself: a plan card before
 * several steps, and exporting a chat. Client-safe (the chat UI imports the catalog): metadata
 * only, no server imports. Spread into AI_TOOLS by ../catalog.ts; the implementations live in
 * ../chatrun.ts.
 *
 * Both are free. plan_steps shows the user an approval card of the steps and what each costs —
 * approving it approves the order of work, never a spend (each paid step still asks when it runs).
 * chat_export files a chat of this property as a Markdown document in its Library.
 */

import type { ToolMeta } from "../types";

export const CHATRUN_META: ToolMeta[] = [
  {
    name: "plan_steps",
    label: "Plan the steps",
    description:
      "Call FIRST, before any other tool, when a request will take 3 or more tool calls or more than one tool that costs credits: steps (in order, each {title, tool, spends}) and an optional estimate. The user sees the plan on a card and approves it, asks for changes (call plan_steps again with the new plan) or cancels (then run nothing). Never for a request one tool answers. Approving is not an approval to spend: each paid step still asks on its own card when it runs. Free.",
    group: "plan",
    icon: "ListChecks",
    navHref: "/ai/chat",
    propertyScoped: false,
    menu: false,
  },
  {
    name: "chat_export",
    label: "Export chat",
    description:
      "Save an AI chat of this property to its Library as a Markdown document (.md): the user's messages, each answer, the steps it took and links to the files it made — none of the hidden parts. id: another chat of this property (default: this chat). Returns the Library item. Free.",
    group: "create",
    icon: "FileText",
    navHref: "/library",
    propertyScoped: false,
    creates: true,
  },
];
