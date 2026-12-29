"use client";

import { usePathname } from "next/navigation";
import { dockHiddenOn } from "@/components/minichat/logic";
import { usePageTools } from "./pageTools";
import { coversWindow } from "./routes";

/** "bar": the floating toolbar. "corner": only the small quick note and AI chat buttons. "none": neither. */
export type BarMode = "bar" | "corner" | "none";

export interface Bar {
  mode: BarMode;
  /** The page fills the window. */
  covers: boolean;
  /** Where the page wants the corner buttons (<PageTools corner>), in px. null: their normal place. */
  cornerBottom: number | null;
  cornerRight: number | null;
}

/** What this page shows at the bottom. The two full chats show nothing, and pages that fill the window show the corner buttons. */
export function useBar(): Bar {
  const pathname = usePathname() ?? "";
  const { bar, cornerBottom, cornerRight } = usePageTools();
  const covers = coversWindow(pathname);
  const mode: BarMode = dockHiddenOn(pathname) ? "none" : covers || !bar ? "corner" : "bar";
  return { mode, covers, cornerBottom, cornerRight };
}
