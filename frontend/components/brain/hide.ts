import type { BrainEdge } from "@/lib/brain/types";
import { kindMeta } from "@/components/brain/palette";

/**
 * What switching kinds off with the legend's eye takes off the map.
 *
 * The user's words were "hide everything related to it": turning off llms.txt has to take the
 * pages it listed with it, and turning off keyword research the keywords it returned. The first
 * version only hid what was left with NO visible link at all, and `within` defeated it: every
 * page an llms.txt run listed is also "within" the user's site, the site stays visible, so
 * every one of those pages stayed on the map with nothing but its site to hang from.
 *
 * So a hidden run takes with it everything it points at, even what a visible run also points at
 * (a keyword a chat happened to mention goes with keyword research). Two things stay, because
 * without them the rest of the map loses its skeleton:
 *
 *   - an entity a VISIBLE run is ABOUT. Hiding llms.txt must not take the user's own site
 *     away from the audit that was run for it: the subject of visible work is not merely
 *     "related" to the hidden kind.
 *   - a site or property that still holds something visible (a page of that site another run
 *     found). `within` is structure, not something a run found.
 *
 * Then anything the hiding left with no visible connection goes too — a site whose pages all
 * went, a property whose sites all went. Containment only counts upwards: a page keeps its
 * site, a site never keeps its pages, which is what used to leave every llms.txt page behind.
 *
 * Runs are never hidden through another kind — each tool's runs have their own eye. Hiding an
 * entity kind (topics, sites…) takes those nodes and whatever only they held together.
 *
 * Pure — returns the ids to leave out of the drawing, hidden kinds' own nodes included.
 */
export function hiddenByKinds(
  nodes: readonly { id: string; kind: string }[],
  edges: readonly Pick<BrainEdge, "source" | "target" | "kind">[],
  hidden: ReadonlySet<string>,
): Set<string> {
  const gone = new Set<string>();
  if (!hidden.size) return gone;
  const kindOf = new Map<string, string>();
  for (const n of nodes) {
    kindOf.set(n.id, n.kind);
    if (hidden.has(n.kind)) gone.add(n.id);
  }
  if (!gone.size) return gone;
  const isRun = (id: string): boolean => kindMeta(kindOf.get(id) ?? "").family === "activity";

  // Per entity: its links (`inner` = the other end sits within this one), which entities a
  // visible run is about, and which ones a hidden run points at.
  const links = new Map<string, { other: string; kind: string; inner: boolean }[]>();
  const subject = new Set<string>();
  const tainted = new Set<string>();
  for (const e of edges) {
    // An edge whose other end was capped out of the payload says nothing about this drawing.
    if (e.source === e.target || !kindOf.has(e.source) || !kindOf.has(e.target)) continue;
    for (const [self, other] of [
      [e.source, e.target],
      [e.target, e.source],
    ] as const) {
      if (isRun(self)) continue;
      (links.get(self) ?? links.set(self, []).get(self)!).push({
        other,
        kind: e.kind,
        inner: e.kind === "within" && self === e.target,
      });
      if (!isRun(other)) continue;
      if (gone.has(other)) tainted.add(self);
      else if (e.kind === "about") subject.add(self);
    }
  }

  // What still holds an entity up. A hidden run's reach beats a visible run's (that is the
  // point of the eye), a visible entity only counts from inside (a page for its site), and
  // semantic similarity is never structure.
  const holds = (self: string, link: { other: string; kind: string; inner: boolean }): boolean => {
    if (gone.has(link.other) || link.kind === "similar") return false;
    if (isRun(link.other)) return !tainted.has(self);
    return link.kind === "within" ? link.inner : !tainted.has(self);
  };

  // Hiding only ever removes, so this settles; containment is shallow (page → site → property).
  for (let changed = true; changed; ) {
    changed = false;
    for (const [id, around] of links) {
      if (gone.has(id) || subject.has(id)) continue;
      // Untouched by the hiding: whatever it was before, it still is.
      if (!tainted.has(id) && !around.some((l) => gone.has(l.other))) continue;
      if (around.some((l) => holds(id, l))) continue;
      gone.add(id);
      changed = true;
    }
  }
  return gone;
}
