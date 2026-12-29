import { History, LayoutGrid, Plus } from "lucide-react";
import type { ToolLink } from "@/components/carousels/parts";

/** Thumb AI's own pages. */
export const THUMB_LINKS: readonly ToolLink[] = [
  { href: "/ai/thumbnails", label: "Library", icon: LayoutGrid },
  { href: "/ai/thumbnails/new", label: "New", icon: Plus },
  { href: "/ai/thumbnails/history", label: "History", icon: History },
];

/** The name a thumbnail is downloaded under. */
export const thumbFile = (title: string, idx: number): string => `${(title || "thumbnail").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${idx + 1}.png`;
