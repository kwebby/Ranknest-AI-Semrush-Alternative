// next/link for the page tests: a plain <a>.
import { createElement, type AnchorHTMLAttributes } from "react";
export default function Link(props: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return createElement("a", props);
}
