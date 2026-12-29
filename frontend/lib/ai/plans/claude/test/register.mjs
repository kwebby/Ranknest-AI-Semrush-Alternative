// node --import ./lib/ai/plans/claude/test/register.mjs --test lib/ai/plans/claude/test/*.test.ts
import { register } from "node:module";

register("./hooks.mjs", import.meta.url);
