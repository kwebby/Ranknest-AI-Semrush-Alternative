// Stands in for next/dynamic in these tests. AI Auto-Link's editor is loaded that way, and it needs a
// real browser. This draws a marker instead, with what the page gave it: which site, and whether it's the demo.
import { createElement } from "react";

export default function dynamic(_load: unknown) {
  return function Later(props: { property?: string | null; demo?: boolean }) {
    return createElement("section", { "aria-label": "AI Auto-Link", "data-property": props.property ?? "none", "data-demo": String(!!props.demo) });
  };
}
