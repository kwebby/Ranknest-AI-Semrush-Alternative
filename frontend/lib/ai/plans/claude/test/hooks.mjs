// Resolve hooks for running this folder's TypeScript tests on Node's own type stripping (no test
// framework, no new dependency): extensionless relative imports get their `.ts`, and the project's
// `@/…` alias maps to the frontend folder, the way Next's bundler resolves them.
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const FRONTEND = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../../..");

function withExtension(file) {
  if (path.extname(file) && existsSync(file) && statSync(file).isFile()) return file;
  for (const candidate of [`${file}.ts`, `${file}.tsx`, path.join(file, "index.ts")])
    if (existsSync(candidate)) return candidate;
  return null;
}

export async function resolve(specifier, context, next) {
  let file = null;
  if (specifier.startsWith("@/")) file = path.join(FRONTEND, specifier.slice(2));
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:"))
    file = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
  if (file) {
    const found = withExtension(file);
    if (found) return next(pathToFileURL(found).href, context);
  }
  return next(specifier, context);
}
