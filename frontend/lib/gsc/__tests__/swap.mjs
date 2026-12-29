// Runs the app's code with parts of it swapped, without changing a file: jiti compiles each module
// through this. SWAPS names a JSON file of [{ file, find, replace }], or [{ file, with }] to use all of
// another file's code instead. Both files are paths from frontend/. Tests use it to take out one protection at a time, and show that they notice. A runner
// can pass swaps of its own, such as pointing a file's "./store" at a fake, which aliases can't do.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** jiti's `transform` option, or nothing when there's nothing to swap. */
export function swapped(frontend, always = []) {
  if (!process.env.SWAPS && !always.length) return {};
  const compiler = createRequire(path.join(frontend, "package.json"))(path.join(frontend, "node_modules/jiti/dist/babel.cjs"));
  const compile = compiler.default ?? compiler;
  const swaps = [...always, ...(process.env.SWAPS ? JSON.parse(readFileSync(process.env.SWAPS, "utf8")) : [])];
  return {
    transform(options) {
      let source = options.source;
      for (const { file, find, replace, with: other } of swaps) {
        if (options.filename !== path.join(frontend, file)) continue;
        if (other) {
          source = readFileSync(path.join(frontend, other), "utf8");
          continue;
        }
        if (source.split(find).length !== 2) throw new Error(`this has to be in ${file} exactly once: ${find}`);
        source = source.replace(find, () => replace);
      }
      return compile({ ...options, source });
    },
  };
}
