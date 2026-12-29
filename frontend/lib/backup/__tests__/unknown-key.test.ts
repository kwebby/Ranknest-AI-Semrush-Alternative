// An older settings file can hold a key this app no longer has, such as TWITTER_API. It's left out
// without an error, and everything else in the file is imported. Made-up keys, a scratch data folder.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const settings = await import("../settings");
const { API_KEY_PROVIDERS } = await import("../types");

const old = JSON.stringify({
  format: "ranknest-settings", formatVersion: 1, createdAt: "2026-06-01T08:00:00.000Z", appVersion: "0.8.1", encrypted: false, summary: [],
  payload: JSON.stringify({ sections: ["api_keys"], env: { OPENAI_API_KEY: "test-openai-key", TWITTER_API: "test-old-x-key" }, client: {} }),
});

describe("a settings file from before a key was taken out", () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-old-key-"));
  const was = process.env.SEOFY_CONFIG_PATH;
  before(() => {
    process.env.SEOFY_CONFIG_PATH = path.join(scratch, "env.local");
    writeFileSync(process.env.SEOFY_CONFIG_PATH, "GOOGLE_API_KEY=test-google-key\n");
  });
  after(() => {
    if (was === undefined) delete process.env.SEOFY_CONFIG_PATH;
    else process.env.SEOFY_CONFIG_PATH = was;
    rmSync(scratch, { recursive: true, force: true });
  });

  it("opens, without the old key in it or in its summary", () => {
    assert.ok(!API_KEY_PROVIDERS.some((p) => (p.envKeys as readonly string[]).includes("TWITTER_API")));
    const file = settings.parseSettingsEnvelope(old);
    assert.deepEqual(settings.decryptSettings(file).env, { OPENAI_API_KEY: "test-openai-key" });
    assert.doesNotMatch(JSON.stringify(file.summary), /twitter|x data/i);
    assert.equal(file.summary.find((s) => s.id === "api_keys")?.items, 1);
  });

  it("imports the rest, and a restore keeps the rest", async () => {
    const payload = settings.decryptSettings(settings.parseSettingsEnvelope(old));
    const text = await settings.stagedEnvText({ ...payload, env: { ...payload.env, TWITTER_API: "test-old-x-key" } });
    assert.match(text, /^OPENAI_API_KEY=test-openai-key$/m);
    assert.match(text, /^GOOGLE_API_KEY=test-google-key$/m);
    assert.doesNotMatch(text, /TWITTER_API|test-old-x-key/);
    // From a file on disk, the way Settings opens it.
    const file = path.join(scratch, "old.rnsettings");
    writeFileSync(file, old);
    const inspected = await settings.inspectSettings({ kind: "path", path: file });
    const done = await settings.applySettingsImport(inspected.token, undefined, { api_keys: "merge" });
    assert.ok(done.applied.some((a) => a.id === "api_keys"), JSON.stringify(done));
    const saved = readFileSync(process.env.SEOFY_CONFIG_PATH!, "utf8");
    assert.match(saved, /^OPENAI_API_KEY=test-openai-key$/m);
    assert.doesNotMatch(saved, /TWITTER_API/);
  });
});
