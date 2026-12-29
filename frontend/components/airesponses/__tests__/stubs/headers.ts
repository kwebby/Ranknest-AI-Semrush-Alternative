// next/headers, for Brand Performance's tests: the property cookie, as a test sets it. Its state is
// shared (see property.ts).
const shared = globalThis as unknown as { __propertyCookie?: { value: string | null } };
export const cookie = (shared.__propertyCookie ??= { value: null });
export const cookies = async () => ({ get: (name: string) => (name === "rn_property" && cookie.value ? { name, value: cookie.value } : undefined) });
