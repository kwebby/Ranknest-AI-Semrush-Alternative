/**
 * Catalog entry for flow_images — images for an AI Flow document's social posts, each at its
 * platform's size and on the user's brand. Client-safe (the chat UI imports the catalog):
 * metadata only, no server imports. Spread into AI_TOOLS by ../catalog.ts; the implementation lives
 * in ../flowimages.ts.
 */

import type { ToolMeta } from "../types";

export const FLOWIMAGES_META: ToolMeta[] = [
  {
    name: "flow_images",
    label: "Images for social posts",
    description:
      "Create an image for each social post of an AI Flow document of this property (by seq or id; node for one post), at each platform's own size: X 4:5, LinkedIn 1:1, Instagram carousel cover 4:5, Reel and Shorts covers 9:16, Pinterest 2:3, Bluesky 16:9, Threads 4:5. The user picks the brand and style on a card, then sees every prompt and the price and is asked first. Saved on each post and in the Library. Use after flow_repurpose.",
    group: "create",
    icon: "ImagePlus",
    navHref: "/flow",
    propertyScoped: false,
    cost: "image",
    long: true,
    creates: true,
    companions: ["flow_read"],
  },
];
