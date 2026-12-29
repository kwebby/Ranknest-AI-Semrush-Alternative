/**
 * Whether an image request that failed was charged for.
 *
 * lib/ai/image.ts and lib/ai/image-openrouter.ts note it beside each error they throw. The error itself
 * doesn't change: not its message, its type or what's logged. Nothing else about the request is kept.
 *
 *  - "no": only when it's certain. It was never sent, its connection never opened, or the provider
 *    refused it before doing any work.
 *  - "yes": the image came back, and then something here went wrong.
 *  - "unknown": everything else, and any error that wasn't noted. Never try these again without asking.
 */

export type Charged = "no" | "unknown" | "yes";

// On globalThis, because each route can have its own copy of this module.
const g = globalThis as typeof globalThis & { __ranknestImageCharges?: WeakMap<object, Charged> };
const charges = (g.__ranknestImageCharges ??= new WeakMap<object, Charged>());

/** Notes it, and gives back the same error to throw. */
export function withCharge<E>(err: E, charged: Charged): E {
  if (typeof err === "object" && err !== null) charges.set(err, charged);
  return err;
}

export const chargeOf = (err: unknown): Charged => (typeof err === "object" && err !== null ? charges.get(err) : undefined) ?? "unknown";

/** What it means when `fetch` itself throws. `host` is where the request was going. */
export const chargeOfFetchError = (err: unknown, host: string): Charged =>
  neverOpened((err as { cause?: unknown } | null | undefined)?.cause, host) ? "no" : "unknown";

/**
 * The address couldn't be found, or no connection to it could be made, so nothing was sent. An error
 * from reading or writing can come after the request has arrived, so its code alone isn't enough: a
 * dropped network gives the same code for both.
 */
function neverOpened(cause: unknown, host: string): boolean {
  if (typeof cause !== "object" || cause === null) return false;
  const { code, syscall, hostname, errors } = cause as { code?: unknown; syscall?: unknown; hostname?: unknown; errors?: unknown };
  // Node tries each of a name's addresses, and reports them together.
  if (Array.isArray(errors) && errors.length) return errors.every((e) => neverOpened(e, host));
  if (syscall === "getaddrinfo") return hostname === host;
  return syscall === "connect" || code === "UND_ERR_CONNECT_TIMEOUT";
}
