// The exact argv and the credential-free environment.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildClaudeArgs, CLAUDE_FLAGS, claudeEnv, FORBIDDEN_FLAGS, isClaudeModelArg, isStrippedEnvName } from "../args";

describe("buildClaudeArgs", () => {
  it("runs print mode, stream-json both ways, one turn, no tools, no MCP, no user settings", () => {
    const args = buildClaudeArgs({ model: "sonnet", systemPromptFile: "/tmp/p.txt" });
    assert.deepEqual(args, [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--input-format",
      "stream-json",
      "--include-partial-messages",
      "--max-turns",
      "1",
      "--model",
      "sonnet",
      "--system-prompt-file",
      "/tmp/p.txt",
      "--disallowedTools",
      "*",
      "--permission-mode",
      "dontAsk",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--setting-sources",
      "project,local",
      "--no-session-persistence",
    ]);
  });

  it("passes only documented flags and never a forbidden one", () => {
    for (const model of ["default", "opus", "claude-sonnet-5"]) {
      const args = buildClaudeArgs({ model, systemPromptFile: "/x", partialMessages: false });
      for (const a of args.filter((x) => x.startsWith("-"))) assert.ok(CLAUDE_FLAGS[a], `${a} is documented`);
      for (const f of FORBIDDEN_FLAGS) assert.ok(!args.includes(f), `${f} is never passed`);
    }
  });

  it("leaves the model to Claude Code for 'default' and refuses a flag-shaped model", () => {
    assert.ok(!buildClaudeArgs({ model: "default", systemPromptFile: "/x" }).includes("--model"));
    assert.throws(() => buildClaudeArgs({ model: "--bare", systemPromptFile: "/x" }));
    assert.equal(isClaudeModelArg("claude-opus-4-1[1m]"), true);
    assert.equal(isClaudeModelArg("-p"), false);
    assert.equal(isClaudeModelArg("a b"), false);
    assert.equal(isClaudeModelArg("anthropic/claude-sonnet-4"), false);
  });
});

describe("claudeEnv", () => {
  it("strips every credential, provider switch and app variable, keeps the rest, puts the binary first on PATH", () => {
    const env = claudeEnv(
      {
        PATH: "/usr/bin:/bin",
        HOME: "/Users/x",
        USER: "x",
        LANG: "en_GB.UTF-8",
        HTTPS_PROXY: "http://proxy:8080",
        ANTHROPIC_API_KEY: "test-anthropic-key",
        ANTHROPIC_AUTH_TOKEN: "t",
        ANTHROPIC_BASE_URL: "https://evil",
        ANTHROPIC_MODEL: "x",
        CLAUDE_CODE_OAUTH_TOKEN: "o",
        CLAUDE_CODE_USE_BEDROCK: "1",
        AWS_BEARER_TOKEN_BEDROCK: "b",
        OPENROUTER_API_KEY: "test-openrouter-key",
        OPENAI_API_KEY: "test-openai-key",
        FAL_KEY: "f",
        GITHUB_TOKEN: "g",
        NODE_OPTIONS: "--require x",
        ELECTRON_RUN_AS_NODE: "1",
        SEOFY_DATA_DIR: "/data",
        SEOFY_LAUNCHER_TOKEN: "launcher",
        SEOFY_DEVICE_ID: "dev",
        SEOFY_CLAUDE_PATH: "/opt/tools/claude",
        SEOFY_SECRETS_KEY: "k",
        CLAUDECODE: "1",
        CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
        CLAUDE_CONFIG_DIR: "/Users/x/.claude-work",
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "999999",
      } as unknown as NodeJS.ProcessEnv,
      { binaryPath: "/opt/tools/claude", maxOutputTokens: 4096.7 },
    );
    assert.deepEqual(Object.keys(env).sort(), [
      "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
      "CLAUDE_CONFIG_DIR",
      "HOME",
      "HTTPS_PROXY",
      "LANG",
      "PATH",
      "USER",
    ]);
    assert.equal(env.PATH, "/opt/tools:/usr/bin:/bin");
    assert.equal(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "4096");
    assert.deepEqual(claudeEnv({ PATH: "/opt/tools" } as unknown as NodeJS.ProcessEnv, { binaryPath: "/opt/tools/claude" }), {
      PATH: "/opt/tools",
    });
  });

  it("never lets a fake-claude control variable look like a credential", () => {
    for (const name of [
      "RANKNEST_FAKE_CLAUDE_MODE",
      "RANKNEST_FAKE_CLAUDE_MODE_FILE",
      "RANKNEST_FAKE_CLAUDE_LOG",
      "RANKNEST_FAKE_CLAUDE_UPSTREAM",
      "RANKNEST_FAKE_CLAUDE_LOGIN",
      "RANKNEST_FAKE_CLAUDE_LOGIN_FILE",
      "RANKNEST_FAKE_CLAUDE_HELP_ALIASES",
      "RANKNEST_FAKE_CLAUDE_DELAY_MS",
      "RANKNEST_FAKE_CLAUDE_RESET_EPOCH",
      "RANKNEST_FAKE_CLAUDE_REPLY",
    ])
      assert.equal(isStrippedEnvName(name), false, name);
    assert.equal(isStrippedEnvName("SSH_AUTH_SOCK"), true);
    assert.equal(isStrippedEnvName("RANKNEST_FAKE_CLAUDE_AUTH"), true, "why the login switch is not called _AUTH");
  });
});
