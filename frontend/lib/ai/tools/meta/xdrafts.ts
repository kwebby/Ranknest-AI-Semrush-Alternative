/**
 * Catalog entries for the "xdrafts" tool family — X Master drafts, schedule, ideas and own posts (X chats).
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../xdrafts.ts.
 *
 * All five work on the X profile an X Master chat is about, so they stay out of the @ menu and
 * out of website chats (lib/ai/agent/loop.ts offers them in X Master chats only). None of them
 * publishes: the app never posts to X, and a scheduled time is a plan on the week calendar.
 */

import type { ToolMeta } from "../types";

export const XDRAFTS_META: ToolMeta[] = [
  {
    name: "x_save_draft",
    label: "Save X draft",
    description:
      "Save a post, thread or video script you wrote to this X profile's drafts in X Master, optionally planned for a local date and time (scheduled_at, YYYY-MM-DDTHH:mm) on the week calendar. Use when the user asks to save or plan a draft. It never posts to X: a scheduled time is only a plan the user publishes themselves. Free; if this answer read outside text first, the user approves the exact text on a card.",
    group: "create",
    icon: "PenLine",
    navHref: "/ai/x-master",
    propertyScoped: false,
    menu: false,
  },
  {
    name: "x_schedule_draft",
    label: "Plan an X draft",
    description:
      "Put a saved X draft on the week calendar, move it, or take it off (scheduled_at null). Pass the draft's id or #number from x_list_drafts and a local date and time (YYYY-MM-DDTHH:mm). Moving or unplanning a draft that already has a slot shows the user an approval card. Nothing is posted: the slot is a plan, the user publishes it themselves.",
    group: "plan",
    icon: "History",
    navHref: "/ai/x-master",
    propertyScoped: false,
    menu: false,
  },
  {
    name: "x_list_drafts",
    label: "X drafts",
    description:
      "List this X profile's saved drafts with their planned time, status (draft, scheduled, posted), kind and text, optionally between two local dates (from, to as YYYY-MM-DD) or by status. Use for 'what is planned this week', before moving a draft, or to pick up a draft to improve. Free.",
    group: "plan",
    icon: "ListTree",
    navHref: "/ai/x-master",
    propertyScoped: false,
    menu: false,
  },
  {
    name: "x_my_posts",
    label: "My X posts",
    description:
      "The profile's own indexed X posts from X Master's index (no live X call): newest first, or ranked by views or likes, with likes, views, reposts, replies and bookmarks where they're known. Retweets are left out. Use to see what landed, find a post to repurpose, or ground advice in real numbers. Free.",
    group: "web",
    icon: "BarChart3",
    navHref: "/ai/x-master",
    propertyScoped: false,
    menu: false,
  },
  {
    name: "x_ideas",
    label: "X post ideas",
    description:
      "X Master's post ideas for this profile. list: the open ideas (saved first). generate: new ideas from the profile's indexed writing and the measured post shapes — uses the user's AI model, and asks before anything that costs. save, used: mark one idea (by id). dismiss: hide one, after the user approves on a card.",
    group: "create",
    icon: "Lightbulb",
    navHref: "/ai/x-master",
    propertyScoped: false,
    menu: false,
  },
];
