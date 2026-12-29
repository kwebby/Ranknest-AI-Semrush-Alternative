// A stand-in server process for exitHook.test.ts (run with `node --import ./register.mjs`, never by the
// test runner itself). argv[2]:
//   baseline  no Claude plan at all: how the process ends on a signal without the hook
//   alone     the Claude plan's hook is the only signal listener (a plain Node server)
//   next      a listener like Next's start-server is registered first: it closes up and exits 143 / 130
//   nohook    a call on a core built by hand (no runtime.ts, so no exit hook): what the hook prevents
// With a plan, one call runs on the fake `claude` (SEOFY_CLAUDE_PATH); "running <pid>" is printed once the
// fake has set up its own signal handling, so the test can signal this process and then check the child.
import { existsSync, readFileSync } from "node:fs";

const style = process.argv[2] ?? "alone";
// The Claude plan is only offered on a Mac. What happens to a running child is the same on Linux, so it is tested there too.
Object.defineProperty(process, "platform", { value: "darwin" });

if (style === "next") {
  let started = false;
  const cleanup = (signal: NodeJS.Signals): void => {
    if (started) return;
    started = true;
    setTimeout(() => process.exit(signal === "SIGINT" ? 130 : 143), 100);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

if (style === "baseline") {
  console.log("running 0");
} else {
  const { claudePlan, createClaudePlanProvider } = await import("../provider");
  let plan = claudePlan;
  if (style === "nohook") {
    const { ClaudeCore } = await import("../core");
    const { defaultClaudeDeps } = await import("../runtime");
    const core = new ClaudeCore(defaultClaudeDeps());
    plan = createClaudePlanProvider(() => core);
  }
  plan.complete({ model: "sonnet", messages: [{ role: "user", content: "hi" }] }).then(
    () => console.log("call ended: ok"),
    (err: unknown) => console.log(`call ended: ${(err as { code?: string })?.code ?? String(err)}`),
  );
  const log = process.env.RANKNEST_FAKE_CLAUDE_LOG ?? "";
  for (;;) {
    const line = existsSync(log) ? readFileSync(log, "utf8").split("\n").find(Boolean) : undefined;
    if (line) {
      console.log(`running ${(JSON.parse(line) as { pid: number }).pid}`);
      break;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

setInterval(() => undefined, 1000);
