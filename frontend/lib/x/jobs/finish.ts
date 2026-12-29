/**
 * Finishing a stopped job with only what it had already bought (lib/x/paid finishPaid). The request was kept
 * with the job, so this works after a restart too.
 *
 * Server-only.
 */

import { ideasWork, type IdeasInput } from "@/lib/x/ideas";
import type { PaidKind, Work } from "@/lib/x/paid";
import { chatWork, publishWork, samplesWork, type SamplesInput } from "./own";
import { pictureWork, type PictureInput } from "./picture";
import { accountWork, postsWork, previewWork, type AccountInput, type PostsInput, type PreviewInput } from "./reading";
import { sourceWork, type SourceInput } from "./sources";
import { writeWork, type WriteInput } from "./write";

/** Null for what can't be finished this way. */
export function workFor(kind: PaidKind, property: string, input: unknown): Work | null {
  if (!property || !input) return null;
  switch (kind) {
    case "write": return (pay) => writeWork(property, input as WriteInput, pay);
    case "picture": return (pay) => pictureWork(property, input as PictureInput, pay);
    case "ideas": return (pay) => ideasWork(property, input as IdeasInput, pay);
    case "posts": return (pay) => postsWork(property, input as PostsInput, pay);
    case "preview": return (pay) => previewWork(input as PreviewInput, pay);
    case "source": return (pay) => sourceWork(property, input as SourceInput, pay);
    case "samples": return (pay) => samplesWork(property, input as SamplesInput, pay);
    case "publish": return (pay) => publishWork(property, input as { id: string }, pay);
    case "chat": return (pay) => chatWork(property, input as { id: string; text: string; turns: number }, pay);
    case "account": return (pay) => accountWork(property, input as AccountInput, pay);
    // Once its one paid step has been kept, it's done.
    case "read": return null;
  }
}
