// Stands in for lib/gsc/service: the account's sites, or a list that couldn't be checked.
export const account = { sites: [] as string[], unchecked: false };

export const listProperties = async () => ({
  properties: account.sites.map((siteUrl) => ({ siteUrl })),
  connected: true,
  ...(account.unchecked ? { unchecked: true } : {}),
});
