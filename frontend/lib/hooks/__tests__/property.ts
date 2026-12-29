// Stands in for components/providers/PropertyProvider: the sites the account has, and the one selected.
export const account = {
  properties: [] as { siteUrl: string; displayName: string; type?: string }[],
  selected: null as { siteUrl: string; displayName: string } | null,
  connected: true,
  loading: false,
  refreshed: 0,
};
/** The same functions on every draw, as the real one's are: a page that loads again when they change would never stop. */
const actions = {
  select: () => undefined,
  refresh: async () => void (account.refreshed += 1),
  lostSite: null,
  dismissLostSite: () => undefined,
  whenLoaded: async () => account.selected,
};
export const useProperty = () => ({ ...account, ...actions });
