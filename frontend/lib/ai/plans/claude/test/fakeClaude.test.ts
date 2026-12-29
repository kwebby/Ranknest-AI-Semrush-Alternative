// The fake `claude` holds the
// adapter to Claude Code's documented command line: it refuses what the real one would refuse and what
// RanknestAI must never do (--bare, a credential or an app variable in the environment, a folder with
// files in it). Spawned for real; nothing here runs the user's Claude Code.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { buildClaudeArgs } from "../args";
import { buildClaudePrompt } from "../streamJson";
import { FAKE_CLAUDE_SOURCE } from "./testSupport";

let root: string;
let fake: string;
let baseEnv: NodeJS.ProcessEnv;

before(() => {
  root = mkdtempSync(join(tmpdir(), "ranknest-fake-claude-"));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "node-bin"));
  fake = join(root, "bin", "claude");
  copyFileSync(FAKE_CLAUDE_SOURCE, fake);
  chmodSync(fake, 0o755);
  symlinkSync(process.execPath, join(root, "node-bin", "node"));
  baseEnv = { PATH: `${join(root, "bin")}:${join(root, "node-bin")}`, HOME: root } as unknown as NodeJS.ProcessEnv;
});
after(() => rmSync(root, { recursive: true, force: true }));

let n = 0;
function run(
  args: string[],
  opts: { env?: Record<string, string>; stdin?: string; cwdFiles?: boolean } = {},
): { status: number | null; stdout: string; stderr: string; events: Record<string, unknown>[] } {
  const cwd = join(root, `run-${++n}`);
  mkdirSync(cwd);
  if (opts.cwdFiles) writeFileSync(join(cwd, "CLAUDE.md"), "x");
  const r = spawnSync(fake, args, { cwd, env: { ...baseEnv, ...opts.env }, input: opts.stdin ?? "", encoding: "utf8" });
  const events = r.stdout
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, events };
}

function promptFile(text: string): string {
  const file = join(root, `prompt-${++n}.txt`);
  writeFileSync(file, text);
  return file;
}

const hello = buildClaudePrompt({ messages: [{ role: "user", content: "hello" }] });

describe("fake claude", () => {
  it("prints a version", () => {
    assert.equal(run(["--version"]).stdout.trim(), "9.9.9 (Claude Code)");
  });

  it("answers the adapter's exact command line in stream-json, ending with a result", () => {
    const args = buildClaudeArgs({ model: "sonnet", systemPromptFile: promptFile(hello.system) });
    const r = run(args, { stdin: hello.stdin });
    assert.equal(r.status, 0);
    const kinds = r.events.map((e) => (e.type === "stream_event" ? "delta" : e.type));
    for (const k of ["system", "delta", "assistant", "result"]) assert.ok(kinds.includes(k), k);
    assert.deepEqual(
      { type: r.events.at(-1)?.type, is_error: r.events.at(-1)?.is_error, result: r.events.at(-1)?.result },
      { type: "result", is_error: false, result: "fake claude (sonnet): hello" },
    );
  });

  const refused: [string[], RegExp, number][] = [
    [["--bare"], /forbidden flag --bare/, 2],
    [["--dangerously-skip-permissions"], /forbidden flag/, 2],
    [["--made-up"], /^error: unknown option '--made-up'/, 1],
  ];
  for (const [extra, stderr, status] of refused) {
    it(`refuses ${JSON.stringify(extra)}`, () => {
      const r = run([...buildClaudeArgs({ model: "default", systemPromptFile: promptFile("s") }), ...extra], {
        stdin: hello.stdin,
      });
      assert.equal(r.status, status);
      assert.match(r.stderr, stderr);
    });
  }

  it("refuses a credential or an app variable in its environment, a positional prompt and a folder with files", () => {
    const args = buildClaudeArgs({ model: "default", systemPromptFile: promptFile("s") });
    const key = run(args, { stdin: hello.stdin, env: { ANTHROPIC_API_KEY: "x" } });
    assert.equal(key.status, 3);
    assert.match(key.stderr, /forbidden environment variable ANTHROPIC_API_KEY/);
    for (const name of ["SEOFY_DATA_DIR", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"])
      assert.equal(run(args, { stdin: hello.stdin, env: { [name]: "1" } }).status, 3, name);
    assert.equal(run([...args, "a prompt"], { stdin: hello.stdin }).status, 5);
    assert.match(run(args, { stdin: hello.stdin, cwdFiles: true }).stderr, /empty working folder/);
    assert.equal(run(args.filter((a) => a !== "--verbose"), { stdin: hello.stdin }).status, 5);
  });

  it("plays an old Claude Code that lacks a flag", () => {
    const args = buildClaudeArgs({ model: "default", systemPromptFile: promptFile("s") });
    const r = run(args, { stdin: hello.stdin, env: { RANKNEST_FAKE_CLAUDE_MODE: "unknown-flag" } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unknown option '--include-partial-messages'/);
  });

  it("answers auth status only when told to, and --help with the aliases it was given", () => {
    const signedIn = run(["auth", "status", "--json"], { env: { RANKNEST_FAKE_CLAUDE_LOGIN: "signed-in" } });
    assert.equal(signedIn.status, 0);
    assert.equal(JSON.parse(signedIn.stdout).loggedIn, true);
    const signedOut = run(["auth", "status", "--json"], { env: { RANKNEST_FAKE_CLAUDE_LOGIN: "signed-out" } });
    assert.equal(signedOut.status, 1);
    assert.equal(JSON.parse(signedOut.stdout).loggedIn, false);
    const old = run(["auth", "status", "--json"]);
    assert.equal(old.status, 1);
    assert.match(old.stderr, /unknown option '--json'/);
    assert.match(run(["--help"], { env: { RANKNEST_FAKE_CLAUDE_HELP_ALIASES: "fable,opus" } }).stdout, /'fable', 'opus'/);
  });

  it("forwards to an OpenAI-compatible mock with the schema the system text names", async () => {
    const chats: Record<string, unknown>[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        chats.push({ url: req.url, ...(JSON.parse(body) as Record<string, unknown>) });
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '{"plan":"ok"}' }, finish_reason: "stop" }],
            usage: { prompt_tokens: 7, completion_tokens: 3 },
          }),
        );
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    try {
      const p = buildClaudePrompt({
        messages: [
          { role: "system", content: "You write plans." },
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
              { type: "text", text: "A title card" },
            ],
          },
        ],
        jsonSchema: { name: "content_plan", schema: { type: "object" } },
      });
      const args = buildClaudeArgs({ model: "sonnet", systemPromptFile: promptFile(p.system) });
      const cwd = join(root, `run-${++n}`);
      mkdirSync(cwd);
      const port = (server.address() as AddressInfo).port;
      // Spawned asynchronously: the mock answers on this process's event loop.
      const child = spawn(fake, args, {
        cwd,
        env: { ...baseEnv, RANKNEST_FAKE_CLAUDE_UPSTREAM: `http://127.0.0.1:${port}/v1` },
      });
      let stdout = "";
      child.stdout.on("data", (c) => (stdout += c));
      child.stdin.end(p.stdin);
      await new Promise((done) => child.on("close", done));
      const events = stdout
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      assert.equal(chats.length, 1);
      assert.equal(chats[0].url, "/v1/chat/completions");
      assert.equal(chats[0].model, "claude-code/sonnet");
      assert.equal((chats[0].response_format as { json_schema: { name: string } }).json_schema.name, "content_plan");
      assert.deepEqual({ type: events.at(-1)?.type, result: events.at(-1)?.result }, { type: "result", result: '{"plan":"ok"}' });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
