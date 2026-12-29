// Stands in for next/headers: the rn_property cookie, as the sidebar's property picker sets it.
export const header = { selected: null as string | null };
export const cookies = async () => ({
  get: (name: string) => (name === "rn_property" && header.selected ? { value: header.selected } : undefined),
});
