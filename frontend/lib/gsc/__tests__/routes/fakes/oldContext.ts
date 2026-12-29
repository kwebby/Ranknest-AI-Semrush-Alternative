// lib/ai/agent/context.ts as it used to be, for proof.test.ts to show that the chat tests catch what was
// wrong with it. ChatSiteRefused is here only because POST /api/ai/runs imports it. Nothing threw it.

import { brainScopeOf, scopeLabel } from "@/lib/brain/scope";
import { resolveProperty } from "@/lib/gsc/resolve";
import { listProperties } from "@/lib/gsc/service";
import type { RunContext } from "@/lib/ai/agent/types";

type PropertyRow = { siteUrl: string; displayName?: string };

async function properties(): Promise<PropertyRow[]> {
  const { properties } = await listProperties().catch(() => ({ properties: [] as PropertyRow[] }));
  return properties;
}

export async function resolveRunContext(input: {
  /** The property the request asked for (the header picker's siteUrl). */
  property: string | null;
  /** Its display name, when the client sent one. */
  propertyLabel?: string | null;
  kbProperty?: string | null;
  /** The saved conversation's Brain, or null for a new conversation. */
  pinnedScope: string | null;
  /** The saved conversation's property label (the first one it was saved under). */
  pinnedProperty?: string | null;
  /** The header picker's selection from the request's cookie, for a new conversation that named none. */
  selectedProperty?: string | null;
}): Promise<RunContext> {
  const kbProperty = input.kbProperty?.trim() || null;
  const xChat = !!kbProperty?.startsWith("x:@") && !input.property;
  const pinnedScope = xChat ? null : input.pinnedScope;

  // Never trusted as access: the selection counts only when it is one of the user's properties,
  // and only for a new chat that is not X Master's (a saved one keeps its own property).
  let property = input.property?.trim() || null;
  const selected = input.selectedProperty?.trim() || null;
  if (!property && !kbProperty && pinnedScope === null && selected && (await properties()).some((p) => p.siteUrl === selected)) {
    property = selected;
  }
  input = { ...input, property };

  let requestedProperty = input.property ?? null;
  let pinnedLabel: string | null = null;
  if (pinnedScope !== null && brainScopeOf(requestedProperty) !== pinnedScope) {
    const home = (await properties()).find((p) => brainScopeOf(p.siteUrl) === pinnedScope) ?? null;
    requestedProperty = home?.siteUrl ?? null;
    pinnedLabel = home?.displayName ?? input.pinnedProperty ?? (pinnedScope ? scopeLabel(pinnedScope) : null);
  }
  // A pinned conversation never falls back to the first connected site: no home site, no site.
  const siteUrl = xChat
    ? null
    : pinnedScope !== null
      ? requestedProperty
        ? await resolveProperty(requestedProperty).catch(() => null)
        : null
      : await resolveProperty(input.property ?? null).catch(() => null);

  // The Brain this chat reads and records into. An X Master chat is its profile's Brain;
  // otherwise the property the user has selected — never resolveProperty's fallback to the
  // first connected site, which would file one site's chat in another's Brain.
  const scope = kbProperty?.startsWith("x:@") ? brainScopeOf(kbProperty) : (pinnedScope ?? brainScopeOf(input.property ?? null));

  let propertyLabel = pinnedLabel ?? (input.propertyLabel?.trim() || null);
  if (!propertyLabel && !xChat && requestedProperty) {
    // The run API does not require the label: name the property the way the picker does.
    propertyLabel = (await properties()).find((p) => p.siteUrl === requestedProperty)?.displayName ?? scopeLabel(brainScopeOf(requestedProperty));
  }
  if (xChat) propertyLabel = input.propertyLabel?.trim() || null;

  return { siteUrl, propertyLabel, scope, xChat, kbNamespace: kbProperty };
}

export class ChatSiteRefused extends Error {
  readonly code = "";
  readonly status = 500;
}
