/**
 * Catalog entries for the "creative" tool family — Edit and repaint carousels; customise, extend and discover thumbnails.
 * Client-safe (the chat UI imports the catalog): metadata only, no server imports. Spread into
 * AI_TOOLS by ../catalog.ts; the implementations live in ../creative.ts.
 *
 * Every one works on a carousel or Thumb AI project of the property this chat is about (its Brain):
 * another property's reads as not found. Painting and rendering spend image credits and the YouTube
 * search spends DataForSEO credits, each asked first; a change to saved text, order or templates is
 * approved on a card; the PDF and the ZIP are free.
 */

import type { ToolMeta } from "../types";

export const CREATIVE_META: ToolMeta[] = [
  {
    name: "carousel_edit",
    label: "Edit carousel",
    description:
      "Change a saved carousel's slides (by seq or id): edit a slide's headline, body or visual direction (slides: [{slide, headline?, body?, visual?}], numbers as carousel_read shows them), add content slides (add: [{after?, headline, body?, visual?}]), remove content slides (remove: [numbers]) or move them (move: [{from, to}]). The cover and the last slide stay first and last. The user approves a before/after card; nothing is painted, and the result names the slides that now need repainting. Read it with carousel_read first. Free.",
    group: "create",
    icon: "PenLine",
    navHref: "/ai/carousels",
    propertyScoped: false,
    companions: ["carousel_read"],
  },
  {
    name: "carousel_repaint",
    label: "Repaint carousel slides",
    description:
      "Paint or re-roll slides of a saved carousel (by seq or id) with its image model: slides \"unpainted\" (default), \"all\", or numbers like \"2,5\". prompt replaces one slide's whole image prompt (as the editor's own prompt); direction adds words to each slide's prompt (\"darker background\"). Each new image replaces the slide's old one, in order, Stop between slides. Afterwards the LinkedIn PDF is printed again when one existed (or export_pdf: true). Uses image generation (count × price), asked first.",
    group: "create",
    icon: "RefreshCw",
    navHref: "/ai/carousels",
    propertyScoped: false,
    cost: "image",
    long: true,
    creates: true,
  },
  {
    name: "carousel_pdf",
    label: "Carousel LinkedIn PDF",
    description:
      "Print a saved carousel's painted slides (by seq or id) as a LinkedIn document PDF, one slide per page, into the Library — the carousel page's LinkedIn PDF button. Unpainted slides are left out; an unchanged carousel hands back its earlier PDF. Free (printed with Chrome, Edge, Brave or Chromium on this computer; without one it offers the print view).",
    group: "create",
    icon: "FileText",
    navHref: "/ai/carousels",
    propertyScoped: false,
    long: true,
    creates: true,
  },
  {
    name: "carousel_zip",
    label: "Carousel slides ZIP",
    description:
      "Save a saved carousel's painted slides (by seq or id) as one ZIP of images (01-hook.png, 02-body.png…) in the Library — the carousel page's ZIP download, made on the server. Unpainted slides are left out. Free.",
    group: "create",
    icon: "FileArchive",
    navHref: "/ai/carousels",
    propertyScoped: false,
    creates: true,
  },
  {
    name: "thumbnail_customise",
    label: "Customise thumbnail",
    description:
      "Re-render ONE variation of a Thumb AI project (project: its # or id; variation: its number as the page shows it) with the user's direction (\"bigger text, warmer light\"), as the page's Customise does. keep_image (default true) feeds the current image back so its composition stays; false re-imagines it from the brief. The new image replaces that variation in place. Uses image generation (1 image), asked first.",
    group: "create",
    icon: "Sparkles",
    navHref: "/ai/thumbnails",
    propertyScoped: false,
    cost: "image",
    long: true,
    creates: true,
  },
  {
    name: "thumbnail_more",
    label: "More thumbnail variations",
    description:
      "Render more variations (count 1-6, default 3) of a Thumb AI project (project: its # or id) with its saved settings, each with a different composition, added after the ones it has (none replaced). One at a time, saved as each lands, Stop between them. Uses image generation (count × price), asked first.",
    group: "create",
    icon: "MonitorPlay",
    navHref: "/ai/thumbnails",
    propertyScoped: false,
    cost: "image",
    long: true,
    creates: true,
  },
  {
    name: "thumbnail_discover",
    label: "Discover top thumbnails",
    description:
      "Only when the user asks: the most-viewed YouTube videos for a keyword and their thumbnails (title, channel, views, date), from one DataForSEO YouTube search (asked first). save_as_templates: [numbers from the list] saves those thumbnails as Thumb AI templates after the user approves a card; within the same chat that reuses the list it found, with no new search.",
    group: "create",
    icon: "TrendingUp",
    navHref: "/ai/thumbnails",
    propertyScoped: false,
    cost: "dataforseo",
  },
];
