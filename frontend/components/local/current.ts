/** Which business the Local tools work on, remembered per property in this browser. Client-only. */

const keyOf = (property: string) => `rn_local_business:${property}`;

export function rememberedBusiness(property: string): string | null {
  if (!property || typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(keyOf(property));
  } catch {
    return null;
  }
}

export function rememberBusiness(property: string, id: string): void {
  if (!property || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(keyOf(property), id);
  } catch {
    /* not kept: the first business is used next time */
  }
}
