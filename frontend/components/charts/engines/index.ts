// Charts for comparing search engines (Google = var(--s1), Bing = var(--s2)), kept generic: a share
// area, a dumbbell, a quadrant scatter and a waffle. Pure SVG/HTML, no data fetching.
export { ShareArea, type ShareAreaProps } from "./ShareArea";
export { Lanes, type LanesProps } from "./Lanes";
export { Dumbbell, type DumbbellProps, type DumbbellRow } from "./Dumbbell";
export { QuadrantScatter, type QuadrantNames, type QuadrantPoint, type QuadrantScatterProps } from "./QuadrantScatter";
export { Waffle, waffleParts, type WaffleItem, type WafflePart, type WaffleProps } from "./Waffle";
export type { EngineSeries } from "./parts";
export {
  countQuadrants,
  gapWords,
  largestRemainder,
  minorIndex,
  quadrantOf,
  shareLine,
  shareSplit,
  sortDumbbell,
  stackDays,
  type DumbbellSort,
  type QuadrantKey,
  type QuadrantSplit,
  type StackedDay,
} from "./math";
