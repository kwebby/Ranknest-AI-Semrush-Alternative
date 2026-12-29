import {
  FileArchive,
  FileCode,
  FileDown,
  FileImage,
  FileSpreadsheet,
  FileText,
  Images,
  Library,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { LibraryItem } from "@/lib/library/types";
import { kindLabel, type LibrarySectionKey } from "./format";

/**
 * The Library's icons, one per kind of thing, used as a second label (never alone): the tab
 * row, the chip on every tile and the glyph a preview falls back to all draw from here, so a
 * PDF looks like a PDF everywhere. The tab icons match the ones the sidebar entry is to use.
 */

export const SECTION_ICON: Record<LibrarySectionKey, LucideIcon> = {
  all: Library,
  docs: FileText,
  pdfs: FileDown,
  spreadsheets: FileSpreadsheet,
  images: FileImage,
  carousels: Images,
};

export function kindIcon(item: Pick<LibraryItem, "kind" | "source">): LucideIcon {
  if (item.source === "flow") return Workflow;
  if (item.source === "carousel") return Images;
  switch (item.kind) {
    case "pdf":
      return FileDown;
    case "csv":
      return FileSpreadsheet;
    case "zip":
      return FileArchive;
    case "image":
      return FileImage;
    case "html":
      return FileCode;
    default:
      return FileText;
  }
}

/** The kind chip: icon and word, so the tile reads the same without colour. */
export function KindChip({ item }: { item: Pick<LibraryItem, "kind" | "source"> }) {
  const Icon = kindIcon(item);
  return (
    <span className="rn-tag shrink-0">
      <Icon className="size-3" aria-hidden />
      {kindLabel(item)}
    </span>
  );
}
