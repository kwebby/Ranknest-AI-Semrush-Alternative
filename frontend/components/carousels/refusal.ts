/**
 * What to tell someone when a request was refused. The server's own sentence comes first (`message`),
 * then ours for a code we know. Null means neither, and the page says what it always has.
 *
 * Carousels, Thumb AI and llms.txt all use this. The four about sites come from lib/gsc/requestSite
 * and the routes that use it, and the rest from lib/carousels/render and lib/ai/paid-images, whose own
 * sentences say more.
 */
const SENTENCES: Record<string, string> = {
  no_property: "It needs one of the sites you've connected. Nothing was started.",
  site_mismatch: "It was asked to use two different sites. Nothing was started.",
  unknown_property: "Your Google account doesn't have that site. Nothing was started.",
  sites_unavailable: "RanknestAI couldn't check which sites your Google account has, so nothing was started. Try again, or reconnect Google under Properties.",
  openai_key_missing: "No OpenAI API key. Add one, then try again.",
  already_generating: 
    "This slide's image is already being made, so a second one wasn't started or charged. It will be saved to the carousel when it's done.",
  slide_changed: "This slide isn't in the carousel any more, so nothing was made or paid for.",
  not_added: "The image was made, but its slide was removed in the meantime, so it wasn't added. The image file has been kept.",
  save_failed: "The image was made but couldn't be saved, so it isn't on its slide. It's been kept: try again, and you won't pay for it again.",
  not_found: "This carousel can't be found. It may have been deleted.",
  maybe_charged: "RanknestAI can't tell whether the provider charged for an earlier request. If you try again, you could be charged twice.",
  image_lost: "This image was made and paid for, but it can't be recovered. Making it again is another charge.",
  image_not_downloaded: "The image was made and paid for, but it couldn't be downloaded. It's been kept, so you can save it again for free.",
  newer_image: "This slide has a newer image, so this one wasn't saved. It's still kept, and nothing was paid for.",
  not_kept: "This image isn't waiting here any more. It may already have been saved or deleted.",
};

/**
 * Where each one is put right. Two sites that don't match are put right on the page itself, by choosing
 * another brand or domain, so that one has no link. Neither have the ones about a slide.
 */
const FIXES: Record<string, "sites" | "keys"> = {
  no_property: "sites",
  unknown_property: "sites",
  sites_unavailable: "sites",
  openai_key_missing: "keys",
};

export interface Refusal {
  error?: unknown;
  message?: unknown;
}

export function refusalText(answer: Refusal | null | undefined): string | null {
  const message = typeof answer?.message === "string" ? answer.message.trim().slice(0, 400) : "";
  if (message) return message;
  const code = answer?.error;
  return typeof code === "string" && Object.hasOwn(SENTENCES, code) ? SENTENCES[code] : null;
}

/** The connected sites, the API keys, or neither. */
export const fixFor = (code: unknown): "sites" | "keys" | null => (typeof code === "string" && Object.hasOwn(FIXES, code) ? FIXES[code] : null);
