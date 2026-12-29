/**
 * The X logo.
 *
 * Lucide ships `Bird`, which is the pre-2023 Twitter logo — wrong brand, and instantly dated
 * to anyone who uses the platform. Lucide's `X` is the close/times glyph, not the wordmark, so
 * neither built-in works.
 *
 * Built with `createLucideIcon` so it satisfies the `LucideIcon` type the nav requires and
 * accepts the same props (size, className, strokeWidth) as every other icon in the app.
 *
 * Unlike Lucide's stroked icons this glyph is a FILLED shape, so fill/stroke are inverted from
 * the library default — without that it renders as an outline of the letter rather than the mark.
 */

import { createLucideIcon } from "lucide-react";

export const XLogo = createLucideIcon("XLogo", [
  [
    "path",
    {
      d: "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z",
      fill: "currentColor",
      stroke: "none",
      key: "xlogo",
    },
  ],
]);

export default XLogo;
