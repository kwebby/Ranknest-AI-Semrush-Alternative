import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { envValue } from "@/lib/env-file";
import { SAMPLE_AI, SAMPLE_KEY } from "../world";
import { LEFT_OVER } from "./start";

test("no setting from the computer is used, only the demo's own", async () => {
  const folder = process.env.SEOFY_DATA_DIR!;
  for (const name of Object.keys(LEFT_OVER)) if (name !== "SEOFY_CLAUDE_PATH") assert.equal(process.env[name], undefined, name);
  assert.equal(await envValue("OPENAI_API_KEY"), `${SAMPLE_KEY}-openai`);
  assert.equal(await envValue("AI_PROVIDER"), SAMPLE_AI.provider);
  for (const name of ["SEOFY_CLAUDE_PATH", "HOME", "USERPROFILE"]) assert.ok(process.env[name]!.startsWith(folder + path.sep), name);
  assert.ok(process.env.PATH, "what Node needs is kept");
});
