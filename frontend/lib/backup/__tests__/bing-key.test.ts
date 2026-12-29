// The Bing Webmaster Tools and Google Maps Platform keys travel with the other API keys: a settings export
// (and so a backup's settings) carries each one when its provider is ticked, leaves it out when it isn't,
// names it in the import summary, and a restore writes it back to .env.local. A scratch data folder,
// made-up keys, nothing reaches the network. One file and one scratch folder for both: test files in this
// folder share a process, and the settings module reads its paths once.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-key-backup-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, ".env.local");
after(() => rmSync(scratch, { recursive: true, force: true }));

const { API_KEY_PROVIDERS } = await import("../types");
const settings = await import("../settings");

const PASS = "a long made-up passphrase for this test";

const CASES = [
  { id: "bing", label: "Bing Webmaster Tools", env: "BING_WEBMASTER_API_KEY", key: "SAMPLE_KEY-bing-backup-test" },
  { id: "google_maps", label: "Google Maps Platform", env: "GOOGLE_MAPS_API_KEY", key: "SAMPLE_KEY-maps-backup-test" },
  { id: "x_api", label: "X API", env: "X_BEARER_TOKEN", key: "SAMPLE_KEY-x-backup-test" },
] as const;

const ENV_FILE = `OPENAI_API_KEY=SAMPLE_KEY-openai\n${CASES.map((c) => `${c.env}=${c.key}`).join("\n")}\n`;

for (const c of CASES) {
  describe(`the ${c.label} key in settings exports and backups`, () => {
    it("is one of the API key providers", () => {
      const p = API_KEY_PROVIDERS.find((x) => x.id === c.id);
      assert.deepEqual(p?.envKeys, [c.env]);
      assert.equal(p?.label, c.label);
    });

    it("is exported when every provider is chosen, and named in the summary", async () => {
      writeFileSync(process.env.SEOFY_CONFIG_PATH!, ENV_FILE);
      const env = await settings.buildSettingsEnvelope({ sections: ["api_keys"], passphrase: PASS });
      const payload = await settings.decryptSettingsAsync(env, PASS);
      assert.equal(payload.env[c.env], c.key);
      const keys = settings.summarize(payload).find((s) => s.id === "api_keys");
      assert.ok(keys, "the summary should have an API keys line");
      assert.match(JSON.stringify(keys), new RegExp(c.label));
    });

    it("is exported alone when only it is ticked, and left out when it isn't", async () => {
      writeFileSync(process.env.SEOFY_CONFIG_PATH!, ENV_FILE);
      const only = await settings.decryptSettingsAsync(
        await settings.buildSettingsEnvelope({ sections: ["api_keys"], providers: [c.id], passphrase: PASS }),
        PASS,
      );
      assert.deepEqual(Object.keys(only.env), [c.env]);
      const without = await settings.decryptSettingsAsync(
        await settings.buildSettingsEnvelope({ sections: ["api_keys"], providers: ["openai"], passphrase: PASS }),
        PASS,
      );
      assert.equal(without.env[c.env], undefined);
      assert.equal(without.env.OPENAI_API_KEY, "SAMPLE_KEY-openai");
    });

    it("is written back to .env.local by a restore", async () => {
      writeFileSync(process.env.SEOFY_CONFIG_PATH!, ENV_FILE);
      const payload = await settings.decryptSettingsAsync(
        await settings.buildSettingsEnvelope({ sections: ["api_keys"], providers: [c.id], passphrase: PASS }),
        PASS,
      );
      writeFileSync(process.env.SEOFY_CONFIG_PATH!, "OPENAI_API_KEY=SAMPLE_KEY-openai\n");
      const text = await settings.stagedEnvText(payload);
      assert.match(text, new RegExp(`^${c.env}=${c.key}$`, "m"));
      assert.match(text, /^OPENAI_API_KEY=SAMPLE_KEY-openai$/m);
    });
  });
}
