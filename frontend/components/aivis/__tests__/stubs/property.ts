// The property picked in the sidebar, for the page tests.
const selected = { siteUrl: "sc-domain:example.com", displayName: "example.com" };
const value = { properties: [selected], selected, connected: true, loading: false, setSelected: () => {} };
/** Pick another property, as if in the sidebar. */
export const pickProperty = (siteUrl: string) => void (value.selected = { siteUrl, displayName: siteUrl });
export const useProperty = () => value;
