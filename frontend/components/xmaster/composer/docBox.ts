/**
 * The text in the composer's "From a document" box, for each profile. An AI can have been paid to read it
 * from a picture, so it's kept outside the page, with a copy in this browser's storage. Leaving or
 * reloading the page doesn't lose it.
 */

import { Kept } from "../kept";
import { takeWhen } from "../paid";

interface DocBox {
  /** The profile's property. */
  readonly id: string;
  readonly text: string;
  readonly copied: boolean;
}

export const docs = new Kept<DocBox>("seofy.xmaster.document.");

export const docText = (property: string): string => docs.get(property)?.text ?? "";

export function setDoc(property: string, next: (text: string) => string): void {
  const text = next(docText(property));
  if (text) docs.put({ id: property, text, copied: docs.copy(property, { id: property, text }) });
  else docs.remove(property);
}

/** Brings back what a reload left in the browser's storage. Not while a page is being drawn. */
export function restoreDoc(property: string): void {
  if (docs.get(property)) return;
  const x = docs.copies().find((c) => (c as Partial<DocBox> | null)?.id === property) as Partial<DocBox> | undefined;
  if (typeof x?.text === "string" && x.text) docs.put({ id: property, text: x.text, copied: true });
}

/** What was read from a file. It's added once, and `job` (if an AI was paid to read it) is taken once it's safe. */
export function landDoc(property: string, text: string, job?: string): void {
  restoreDoc(property);
  if (!job || !docText(property).includes(text)) setDoc(property, (was) => (was.trim() ? `${was}\n\n${text}` : text));
  if (job) takeWhen(property, job, docs, () => docs.get(property)?.copied ?? true);
}
