/** Imported before a test file: turns demo mode on as the app does, in the test's own temporary data folder. */
import { startSampleMode } from "../index";

/** Settings a computer might have. settings.test.ts checks that none of them is still there afterwards. */
export const LEFT_OVER = {
  OPENAI_API_KEY: "test-openai-key", ANTHROPIC_API_KEY: "test-anthropic-key", DATABASE_URL: "postgres://test.example/app", HTTPS_PROXY: "http://proxy.example:3128",
  AI_PROVIDER: "claude", SEOFY_CLAUDE_PATH: "/usr/local/bin/claude", SEOFY_CONFIG_PATH: "/somewhere/else", RANKNEST_X_PROVIDER: "example", SOME_NEW_SETTING: "on",
};
Object.assign(process.env, LEFT_OVER);
startSampleMode();
