"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { addPageTools, refreshPageTools, type Choice, type PageToolsProps } from "./shell/pageTools";

export { usePageTitle } from "./shell/tabStore";
export type { PageToolsProps };
/** One of a page's views: { value, label, icon? }. */
export type PageView<V extends string = string> = Choice<V>;

// A layout effect, so the toolbar changes in the same paint as the page. Layout effects don't run on
// the server, and React warns about them there.
const useSyncEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Puts this page's views, export and Ask AI question in the floating toolbar. Draws nothing. They go
 * when the page (or the tab that draws this) closes.
 *
 *   <PageTools
 *     views={[{ value: "table", label: "Table", icon: Table2 }, { value: "map", label: "Map", icon: Network }]}
 *     view={view}
 *     onView={setView}
 *     onExport={exportCsv}
 *     ask={`What should I fix first on ${site}?`}
 *   />
 *
 * Every prop is optional. Pass new arrays and functions on every render if you like: a click always
 * calls the latest ones, and this can't cause a render loop.
 */
export function PageTools<V extends string = string>(props: PageToolsProps<V>): null {
  // Each view the toolbar hands back came from this page's own list, so V is safe.
  const latest = useRef(props as unknown as PageToolsProps);
  useSyncEffect(() => {
    latest.current = props as unknown as PageToolsProps;
    refreshPageTools();
  });
  useSyncEffect(() => addPageTools(() => latest.current), []);
  return null;
}
