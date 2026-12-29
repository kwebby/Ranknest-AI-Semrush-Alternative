/**
 * Runs tasks in the order they're asked for, at most `atOnce` at a time. A task that fails frees its place
 * like any other, and a freed place goes straight to the next one waiting.
 */
export function createQueue(atOnce: number) {
  let busy = 0;
  const waiting: (() => void)[] = [];
  return async function inTurn<T>(task: () => Promise<T>): Promise<T> {
    if (busy < atOnce) busy += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy -= 1;
    }
  };
}
