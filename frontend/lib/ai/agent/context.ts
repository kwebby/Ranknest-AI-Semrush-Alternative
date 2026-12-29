/**
 * Which property, Brain and knowledge base a turn is about — decided by the server before the run
 * starts, never by the model and never by the request alone.
 *
 * Moved from app/api/ai/chat/route.ts unchanged in substance:
 *  - An X Master chat is about its X profile (kbProperty "x:@handle") and has no property. It must
 *    not borrow the first connected Search Console site: Search Console tools, Brand Voice and the
 *    knowledge base would all quietly run against an unrelated website.
 *  - A conversation belongs to ONE property for its whole life — the one it was first saved under.
 *    Continued after the user switched property in the header, or reopened from the history
 *    rail, it stays about its own property: its Brain for memory and its Search Console site for
 *    tools. Otherwise one turn would read and record into another site's Brain while the
 *    conversation itself stays filed in the first.
 *  - A NEW conversation whose request named no property (a message sent before the header picker
 *    had loaded its list) is about the property the picker has selected, as the request's
 *    `rn_property` cookie carries it (`selectedProperty`) — and only when that is one of the
 *    user's properties. It used to be filed in General with the first site's tools.
 *
 * There is ONE site, and the tools, approval cards, schedules, knowledge base, Brand Voice, Brain and
 * label all come from it. It's never picked for the user: a site that's named, or a saved chat's
 * own, has to be one the account has. If it isn't, or the account's sites can't be checked (offline,
 * the saved list is used: lib/gsc/resolve), this throws ChatSiteRefused, before the run starts, so no tool runs and no card shows. It used to become
 * the first connected site, while the Brain stayed with the one asked for.
 *
 * General chats and X Master chats have no site, so they never need one.
 *
 * Server-only.
 */

import { brainScopeOf, scopeLabel } from "@/lib/brain/scope";
import { accountSites } from "@/lib/gsc/resolve";
import type { RunContext } from "./types";

type PropertyRow = { siteUrl: string; displayName?: string };

/** Why a chat's site was refused. `message` is written for the user. POST /api/ai/runs sends both on. */
export class ChatSiteRefused extends Error {
  readonly status: 400 | 404 | 503;
  constructor(
    readonly code: "site_mismatch" | "unknown_property" | "sites_unavailable",
    message: string,
  ) {
    super(message);
    this.name = "ChatSiteRefused";
    this.status = code === "unknown_property" ? 404 : code === "site_mismatch" ? 400 : 503;
  }
}

async function properties(): Promise<PropertyRow[]> {
  try {
    return await accountSites();
  } catch (err) {
    console.error("[ai] couldn't check the account's sites:", String((err as Error)?.message ?? err).slice(0, 200));
    throw new ChatSiteRefused("sites_unavailable", "RanknestAI couldn't check which sites your Google account has, so nothing was started. Try again, or reconnect Google under Properties.");
  }
}

const isXScope = (scope: string) => scope.startsWith("x:@");
const nameOf = (site: string) => scopeLabel(brainScopeOf(site));

/** The site a saved chat is about: its Brain's. Of one website's properties, the one the picker shows, then the one it was saved under. */
async function pinnedSite(scope: string, asked: string | null, savedLabel: string | null): Promise<PropertyRow> {
  const own = (await properties()).filter((p) => brainScopeOf(p.siteUrl) === scope);
  const site = own.find((p) => p.siteUrl === asked) ?? own.find((p) => !!savedLabel && p.displayName === savedLabel) ?? own[0];
  if (site) return site;
  throw new ChatSiteRefused(
    "unknown_property",
    `This chat is about ${savedLabel || scopeLabel(scope)}, which isn't connected any more, so nothing was started. Connect it again under Properties, or start a new chat.`,
  );
}

/** The site a new chat is about: the one its message names, else the picker's. Null: none, so it's a General chat. */
async function newChatSite(named: string | null, selected: string | null): Promise<PropertyRow | null> {
  if (!named && !selected) return null;
  const all = await properties();
  if (!named) return all.find((p) => p.siteUrl === selected) ?? null; // A cookie isn't access.
  const site = all.find((p) => p.siteUrl === named);
  if (site) return site;
  throw new ChatSiteRefused("unknown_property", `${nameOf(named)} isn't connected, so nothing was started. Pick another site at the top left, or connect it under Properties.`);
}

export async function resolveRunContext(input: {
  /** The property the request asked for (the header picker's siteUrl). */
  property: string | null;
  /** Its display name, when the client sent one. Only an X Master chat uses it: a site's comes from the account. */
  propertyLabel?: string | null;
  kbProperty?: string | null;
  /** The saved conversation's Brain, or null for a new conversation. */
  pinnedScope: string | null;
  /** The saved conversation's property label (the first one it was saved under). */
  pinnedProperty?: string | null;
  /** The header picker's selection from the request's cookie, for a new conversation that named none. */
  selectedProperty?: string | null;
}): Promise<RunContext> {
  const named = input.property?.trim() || null;
  const kbProperty = input.kbProperty?.trim() || null;

  if (kbProperty?.startsWith("x:@") && !named) {
    return { siteUrl: null, propertyLabel: input.propertyLabel?.trim() || null, scope: brainScopeOf(kbProperty), xChat: true, kbNamespace: kbProperty };
  }

  const scope = input.pinnedScope;
  const site =
    scope === null
      ? await newChatSite(named ?? kbProperty, input.selectedProperty?.trim() || null)
      : scope && !isXScope(scope)
        ? await pinnedSite(scope, named, input.pinnedProperty?.trim() || null)
        : null;
  // A knowledge base of its own (another site's, another Brain's or an X profile's) would be a second subject.
  if (kbProperty && kbProperty !== site?.siteUrl) {
    throw new ChatSiteRefused("site_mismatch", "This message asks for one site and another one's knowledge base, so nothing was started. Pick the site at the top left, and try again.");
  }

  return {
    siteUrl: site?.siteUrl ?? null,
    propertyLabel: site ? site.displayName || nameOf(site.siteUrl) : null,
    scope: scope ?? brainScopeOf(site?.siteUrl ?? null),
    xChat: false,
    kbNamespace: null,
  };
}
