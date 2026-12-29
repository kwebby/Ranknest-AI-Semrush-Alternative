// The log: <home>/logs/ranknest.log, and its end in memory for Settings → System status.
import fs from "node:fs";
import path from "node:path";

const KEEP_LINES = 1000;
const MAX_BYTES = 5 * 1024 * 1024;

/** Keys and one-time tokens never belong in a log somebody may attach to a question. */
const hide = (line) =>
  line
    .replace(/([?&](?:t|key|token|code|state|api_key|access_token)=)[^&\s"']+/gi, "$1…")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 …")
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, "…");

export function openLog(home, { echo = false } = {}) {
  const dir = path.join(home, "logs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "ranknest.log");
  try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, path.join(dir, "ranknest.old.log")); } catch { /* there isn't one yet */ }
  const out = fs.openSync(file, "a", 0o600);
  const lines = [];
  function write(from, text) {
    for (const raw of String(text).split(/\r?\n/)) {
      if (!raw.trim()) continue;
      const line = `${new Date().toISOString()} [${from}] ${hide(raw.trimEnd())}`;
      lines.push(line);
      if (lines.length > KEEP_LINES) lines.shift();
      try { fs.writeSync(out, `${line}\n`); } catch { /* a full disk mustn't stop the app */ }
      if (echo) console.log(line);
    }
  }
  return { file, write, from: (name) => (text) => write(name, text), tail: () => lines.join("\n") };
}
