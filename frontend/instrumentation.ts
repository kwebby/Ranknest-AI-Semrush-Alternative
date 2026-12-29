/**
 * Runs once when the Next server starts, in development and in production.
 *
 * It arms the scheduled-tasks-and-reminders ticker (lib/schedule/ticker.ts) so schedules run, and a
 * run missed while the app was closed catches up, from launch, not only once some page happens to
 * call a route that arms it. GET /api/notifications arms it too (the app shell polls it from every
 * page), so a server where this did not run still gets it within a minute of a window opening.
 *
 * Only the Node.js runtime: the edge runtime (middleware) has no timers that outlive a request and
 * no database. The ticker module imports nothing heavy at load, so the server is not held up here.
 */
export async function register(): Promise<void> {
  // The import sits INSIDE the runtime check (Next's documented form): the build replaces
  // NEXT_RUNTIME per compile, so the edge compile drops this block, and the database modules the
  // ticker pulls in (pg, fs), instead of failing on them. An early `return` does not get pruned.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Demo mode comes first: before any key is read, and before anything could contact a real service.
    if (process.env.RANKNEST_SAMPLE === "1") {
      try {
        const { startSampleMode } = await import("./sample");
        startSampleMode();
      } catch (err) {
        // Never carry on without it: the server would be a normal one, started by someone who asked for the demo.
        console.error(`\n${(err as Error)?.message ?? err}\n`);
        process.exit(1);
      }
    }
    try {
      const { ensureScheduleTicker } = await import("./lib/schedule/ticker");
      ensureScheduleTicker();
    } catch (err) {
      // Schedules then start with the first GET /api/notifications instead.
      console.error("[schedule] could not arm the ticker at start:", (err as Error)?.message ?? err);
    }
    // AI Visibility tracking runs the app was in the middle of resume COLLECTING (free: DataForSEO
    // charges when a task is set and keeps results 30 days); unsent checks wait for the user.
    try {
      const { resumeRuns } = await import("./lib/geo/visibility/runner");
      void resumeRuns().catch(() => undefined);
    } catch (err) {
      console.error("[aivis] could not resume tracking runs at start:", (err as Error)?.message ?? err);
    }
  }
}
