import { FileText, Plus } from "lucide-react";
import type { ToolLink } from "@/components/carousels/parts";

/** The llms.txt generator's own pages. */
export const LLMS_LINKS: readonly ToolLink[] = [
  { href: "/ai/llms-txt", label: "All files", icon: FileText },
  { href: "/ai/llms-txt/new", label: "New", icon: Plus },
];
