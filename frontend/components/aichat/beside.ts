/**
 * What the side panel can show of something a reply made, and where the app keeps it. The address is
 * always put together here from an id that has been checked, never taken from a reply: a request sent
 * to an address a model chose could start a job or spend credits. Each one only reads. Pure.
 */

import type { RunArtifact } from "@/lib/ai/agent/protocol";
import { libraryScopedHref } from "./runState";

export type BesideSource =
  /** A saved file: a table, document, PDF, picture or ZIP. */
  | { from: "library"; url: string }
  | { from: "carousel"; url: string }
  | { from: "flow"; url: string };

const LIBRARY_ID = /^(?:\d{1,12}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const CAROUSEL_PAGE = /^\/ai\/carousels\/([A-Za-z0-9-]{1,64})$/;
const FLOW_PAGE = /^\/flow\/(\d{1,12})(?:[?#].*)?$/;

export function besideSource(a: Pick<RunArtifact, "kind" | "href" | "librarySeq" | "libraryId">, scope?: string | null): BesideSource | null {
  if (a.kind === "audit" || a.kind === "link") return null;
  const id = a.librarySeq != null ? String(a.librarySeq) : (a.libraryId ?? "");
  if (LIBRARY_ID.test(id)) return { from: "library", url: libraryScopedHref(`/api/library/${id}`, scope) };
  const carousel = CAROUSEL_PAGE.exec(a.href);
  if (carousel) return { from: "carousel", url: `/api/carousels/${carousel[1]}` };
  const flow = FLOW_PAGE.exec(a.href);
  if (flow) return { from: "flow", url: `/api/flow?seq=${flow[1]}` };
  return null;
}

/** A saved text file's own address, when it's one the panel can read as words. Anything else shows from its preview. */
export function textFileUrl(url: string | null | undefined): string | null {
  if (!url || !/^\/api\/library\/file\?name=\d{4}-\d{2}(?:%2F|\/)[0-9a-f]{64}\.(?:md|txt)(?:&id=[0-9a-f-]{36})?$/i.test(url)) return null;
  return url;
}
