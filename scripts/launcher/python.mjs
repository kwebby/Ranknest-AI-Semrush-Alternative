// Finds a Python 3.10 or newer for the optional crawler.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { systemEnv } from "./settings.mjs";

const MIN_MINOR = 10;
/** Most dependable first: ready-made packages for the very newest Python sometimes come late. */
const PREFERRED = [13, 12, 14, 11, 10];

/** What a program prints, or null when it fails, isn't there or takes too long. */
export function output(file, args, { timeoutMs = 5000, env = systemEnv(), cwd } = {}) {
  return new Promise((resolve) => {
    let out = "", child;
    try {
      child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch {
      return resolve(null);
    }
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(null); }, timeoutMs);
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => { out += text; });
    child.on("error", () => { clearTimeout(timer); resolve(null); });
    child.on("close", (code) => { clearTimeout(timer); resolve(code === 0 ? out : null); });
  });
}

function candidates() {
  const home = os.homedir();
  const names = [...PREFERRED.map((m) => `python3.${m}`), "python3", "python"];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return ["py", "python", "python3", ...PREFERRED.flatMap((m) => [path.join(local, "Programs", "Python", `Python3${m}`, "python.exe"), `C:\\Python3${m}\\python.exe`])];
  }
  const dirs = ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", path.join(home, ".pyenv", "shims"), path.join(home, ".local", "bin"), "/usr/bin"];
  return [...names, ...dirs.flatMap((dir) => names.map((name) => path.join(dir, name))), ...PREFERRED.map((m) => `/Library/Frameworks/Python.framework/Versions/3.${m}/bin/python3`)];
}

/** The command that starts it, or null. */
export async function findPython() {
  const seen = new Set(), found = [];
  for (const command of candidates()) {
    let key = command;
    if (path.isAbsolute(command)) {
      try { key = fs.realpathSync(command); } catch { continue; }
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const [, major, minor] = /Python (\d+)\.(\d+)/.exec((await output(command, command === "py" ? ["-3", "--version"] : ["--version"])) ?? "") ?? [];
    if (Number(major) !== 3 || Number(minor) < MIN_MINOR) continue;
    const rank = PREFERRED.indexOf(Number(minor));
    found.push({ command, args: command === "py" ? ["-3"] : [], version: `3.${minor}`, rank: rank === -1 ? PREFERRED.length : rank });
  }
  return found.sort((a, b) => a.rank - b.rank)[0] ?? null;
}
