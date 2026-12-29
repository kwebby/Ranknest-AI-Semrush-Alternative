/**
 * "Use my Claude plan": no `claude` run outlives the server. The runs
 * belong to the Next server, which the launcher (scripts/start.mjs) ends with SIGTERM. A `claude` child started with `detached: false` is NOT
 * killed when its parent dies on macOS, so it would keep answering — and spending the user's plan —
 * with nobody listening.
 *
 * On SIGTERM / SIGINT every registered target stops: queued calls fail, running calls end as
 * 'canceled' (so their HTTP responses finish and the server's graceful close is not held up), and each
 * child gets a SIGINT → SIGTERM → SIGKILL ladder. On 'exit' whatever is still running gets
 * SIGKILL, synchronously.
 *
 * The server's own exit behaviour does not change. Adding a signal listener in Node replaces the
 * default "terminate" action, so:
 *   - when another listener is there (Next's start-server registers one that closes the server and
 *     exits 143 / 130), it stays in charge and this listener only stops the runs;
 *   - when this is the only listener, it does what the signal would have done: it kills the children,
 *     removes itself and raises the same signal again, so the process ends exactly as it would have.
 *
 * Installed once per process (globalThis), the first time a target registers.
 *
 * Server-only.
 */

export interface ExitTarget {
  /** SIGTERM / SIGINT: stop the calls and ask the children to end. */
  stop(): void;
  /** Process exit: SIGKILL whatever is still running. Must be synchronous. */
  killAll(): void;
}

/** The slice of `process` the hook uses (tests pass their own). */
export interface ExitProcess {
  pid: number;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
  listenerCount(event: string): number;
  kill(pid: number, signal: string): unknown;
}

const SIGNALS = ["SIGTERM", "SIGINT"] as const;

interface ExitState {
  targets: Set<ExitTarget>;
  exiting: boolean;
  uninstall: (() => void) | null;
}

const KEY = "__ranknestClaudePlanExit";
type WithState = { [KEY]?: Map<ExitProcess, ExitState> };

function states(): Map<ExitProcess, ExitState> {
  const g = globalThis as unknown as WithState;
  return (g[KEY] ??= new Map());
}

function each(targets: Set<ExitTarget>, fn: (t: ExitTarget) => void): void {
  for (const t of targets) {
    try {
      fn(t);
    } catch {
      // one target never stops the others
    }
  }
}

function install(proc: ExitProcess, state: ExitState): void {
  const onSignal = (signal: (typeof SIGNALS)[number]) => (): void => {
    state.exiting = true;
    each(state.targets, (t) => t.stop());
    if (proc.listenerCount(signal) <= 1) {
      // Nobody else will end the process: do what the signal would have done without us.
      each(state.targets, (t) => t.killAll());
      state.uninstall?.();
      proc.kill(proc.pid, signal);
    }
  };
  const handlers = SIGNALS.map((signal) => [signal, onSignal(signal)] as const);
  const onExit = (): void => {
    state.exiting = true;
    each(state.targets, (t) => t.killAll());
  };
  for (const [signal, handler] of handlers) proc.on(signal, handler);
  proc.on("exit", onExit);
  state.uninstall = () => {
    for (const [signal, handler] of handlers) proc.removeListener(signal, handler);
    proc.removeListener("exit", onExit);
    state.uninstall = null;
  };
}

/** Registers a target (installing the listeners on first use). Returns an unregister function. */
export function registerExitTarget(target: ExitTarget, proc: ExitProcess = process as unknown as ExitProcess): () => void {
  const all = states();
  let state = all.get(proc);
  if (!state) {
    state = { targets: new Set(), exiting: false, uninstall: null };
    all.set(proc, state);
  }
  if (!state.uninstall && !state.exiting) install(proc, state);
  state.targets.add(target);
  const s = state;
  return () => {
    s.targets.delete(target);
  };
}

/** True once the process received SIGTERM / SIGINT or began to exit. */
export function processExiting(proc: ExitProcess = process as unknown as ExitProcess): boolean {
  return states().get(proc)?.exiting === true;
}
