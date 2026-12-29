// The RanknestAI mark's shapes. The app icon, BrandMark and Mascot all draw them, so change them only together.

/** The colour behind the mark: Forest. */
export const BRAND_TILE = "#0B3B26";

/** The four blocks of the RanknestAI mark, in a 64-unit icon. `small` has wider gaps, for 24 px and under. */
export const BRAND_BLOCKS = {
  large: [
    { part: "topLeft", fill: "#FFFFFF", d: "M14.4 12H28.1A2.4 2.4 0 0 1 30.5 14.4V28.1A2.4 2.4 0 0 1 28.1 30.5H14.4A2.4 2.4 0 0 1 12 28.1V14.4A2.4 2.4 0 0 1 14.4 12Z" },
    { part: "bowl", fill: "#5BD694", d: "M35.9 12H42.75A9.25 9.25 0 0 1 42.75 30.5H35.9A2.4 2.4 0 0 1 33.5 28.1V14.4A2.4 2.4 0 0 1 35.9 12Z" },
    { part: "bottomLeft", fill: "#FFFFFF", d: "M14.4 33.5H28.1A2.4 2.4 0 0 1 30.5 35.9V49.6A2.4 2.4 0 0 1 28.1 52H14.4A2.4 2.4 0 0 1 12 49.6V35.9A2.4 2.4 0 0 1 14.4 33.5Z" },
    { part: "leg", fill: "#F5B93B", d: "M33.5 36.08A2.4 2.4 0 0 1 36.258 33.707A18.5 18.5 0 0 1 51.793 49.242A2.4 2.4 0 0 1 49.42 52H35.9A2.4 2.4 0 0 1 33.5 49.6Z" },
  ],
  small: [
    { part: "topLeft", fill: "#FFFFFF", d: "M10.88 8H25.12A2.88 2.88 0 0 1 28 10.88V25.12A2.88 2.88 0 0 1 25.12 28H10.88A2.88 2.88 0 0 1 8 25.12V10.88A2.88 2.88 0 0 1 10.88 8Z" },
    { part: "bowl", fill: "#5BD694", d: "M38.88 8H46A10 10 0 0 1 46 28H38.88A2.88 2.88 0 0 1 36 25.12V10.88A2.88 2.88 0 0 1 38.88 8Z" },
    { part: "bottomLeft", fill: "#FFFFFF", d: "M10.88 36H25.12A2.88 2.88 0 0 1 28 38.88V53.12A2.88 2.88 0 0 1 25.12 56H10.88A2.88 2.88 0 0 1 8 53.12V38.88A2.88 2.88 0 0 1 10.88 36Z" },
    { part: "leg", fill: "#F5B93B", d: "M36 39.124A2.88 2.88 0 0 1 39.364 36.285A20 20 0 0 1 55.715 52.636A2.88 2.88 0 0 1 52.876 56H38.88A2.88 2.88 0 0 1 36 53.12Z" },
  ],
} as const;
