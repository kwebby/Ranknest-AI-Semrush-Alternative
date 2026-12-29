/**
 * What a slide's image was made from, and whether the slide still says that. Each image is saved with the
 * exact text it was asked for with (render.ts), because the text can change while it's being made.
 *
 * Only whole, exact text is compared. Short text is often part of other text, so finding it in a prompt
 * proves nothing. Images from before this was recorded have no record: nobody can tell what they were
 * made from, so they're never called out of date.
 *
 * Pure: safe in the browser and on the server.
 */

import type { CarouselSlide, MadeFrom } from "./types";

type SlideText = Pick<CarouselSlide, "headline" | "body" | "visual">;

/** The same headline, body and visual direction, exactly. */
export const sameWords = (a: SlideText, b: SlideText): boolean => a.headline === b.headline && a.body === b.body && a.visual === b.visual;

/** The same text, and the same of everything else that decides the image. */
export const sameMadeFrom = (a: MadeFrom | null | undefined, b: MadeFrom): boolean => !!a && sameWords(a, b) && a.request === b.request;

/** Its image was made from text that's different from what the slide says now. */
export const isOutdated = (slide: SlideText & Pick<CarouselSlide, "imageUrl" | "madeFrom">): boolean =>
  !!slide.imageUrl && !!slide.madeFrom && !sameWords(slide.madeFrom, slide);
