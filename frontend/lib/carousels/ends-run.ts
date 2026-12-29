/**
 * The refusals that end a run, on the page and in AI chat. Something has to be put right, or somebody has
 * to say yes, before this slide can have its image. The slides after it copy its style, so going on would
 * pay for slides painted without it. (An `already_generating` is waited for first.)
 *
 * Pure: safe in the browser and on the server.
 */
export const ENDS_RUN: ReadonlySet<string> = new Set([
  "maybe_charged",
  "image_lost",
  "image_not_downloaded",
  "save_failed",
  "paid_images_full",
  "cannot_keep",
  "cannot_check",
]);
