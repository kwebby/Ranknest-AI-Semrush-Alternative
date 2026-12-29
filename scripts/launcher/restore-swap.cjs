"use strict";
/**
 * Restore swap: puts a prepared backup restore in place while the server is stopped.
 *
 * The server stages a restore next to the live data while the app keeps running
 * (<data>/.backup-work/restore-<id>/ + restore-plan.json, see RestorePlan in
 * frontend/lib/backup/types.ts). Nothing live changes until the user presses "Restart now": the
 * launcher (scripts/start.mjs) writes pending-restore.json in its own folder (writePendingRestore),
 * stops the server, calls applyPendingRestore() and starts the server again. It also calls it at
 * every start, for a restore that was waiting or interrupted when the app went away. With no
 * PGlite open anywhere the swap is a handful of renames on one volume instead of surgery on a
 * live database — and it is the only order that works on Windows, which refuses to rename a
 * folder another process still has open.
 *
 * Guarantees:
 *   - Every item is validated before the first rename (allowlisted target, staged copy strictly
 *     inside the staging folder, the right kind, no symlinks). A bad plan changes nothing.
 *   - The marker is deleted before the first rename, so a crash mid-swap can never boot-loop.
 *   - Every step goes into a write-ahead journal inside the safety folder. On any error the
 *     completed steps are undone in reverse; if the process dies mid-swap, the next launch finds
 *     the journal and undoes it the same way. Live data ends up fully restored or exactly as it was.
 *   - Replaced data is moved, never deleted: <data>/before-restore-<YYYYMMDD-HHMMSS>[-n]/<rel>.
 *
 * CommonJS, Node built-ins only, synchronous by design (it runs once at
 * boot, before anything else touches the data folder) — unit-testable with plain node.
 */
const fs = require("fs");
const path = require("path");

const MARKER_FILE = "pending-restore.json";
const PLAN_FILE = "restore-plan.json";
const RESULT_FILE = ".restore-result.json";
const JOURNAL_FILE = "restore-journal.json";
const INFO_FILE = "restore-info.json";
const WORK_DIR = ".backup-work";
const SAFETY_PREFIX = "before-restore-";
const SAFETY_RE = /^before-restore-\d{8}-\d{6}(?:-\d+)?$/;
const STAGING_REL_RE = /^\.backup-work\/restore-[A-Za-z0-9._-]+$/;
const ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
/** A rollback that crashes the process itself is retried on this many launches, then left for a person. */
const MAX_RECOVERY_ATTEMPTS = 3;
/** Windows: antivirus, the search indexer or Explorer briefly hold files; those renames succeed a moment later. */
const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRIES = 5;

/**
 * Everything a restore may replace, and what kind of thing each is. The file areas mirror
 * FILE_AREAS in frontend/lib/backup/types.ts (rel column) — keep the two lists in sync.
 */
const FILE_AREA_RELS = ["carousel-images", "carousel-files", "thumb-files", "x-master/assets", "seofy-data", "library"];
const ALLOWED_ITEMS = new Map([
  ["pgdata", "dir"],
  ...FILE_AREA_RELS.map((rel) => [rel, "dir"]),
  [".env.local", "file"],
  [".restore-client.json", "file"],
]);

/** A validation failure the user can read: always means nothing was changed. */
class RestoreSwapError extends Error {}

/* ───────────────────────────── small fs helpers ───────────────────────────── */

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* spin — only reached where Atomics.wait is not allowed */
    }
  }
}

/** Run `fn`, retried with a short synchronous backoff on the transient Windows lock errors. */
function withRetry(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (attempt >= RENAME_RETRIES || !RETRY_CODES.has(e && e.code)) throw e;
      sleepSync(50 * (attempt + 1));
    }
  }
}

function renameWithRetry(from, to, rename = fs.renameSync) {
  return withRetry(() => rename(from, to));
}

function lexists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch (e) {
    if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) return false;
    throw e;
  }
}

function isRegularFile(p) {
  try {
    return fs.lstatSync(p).isFile();
  } catch {
    return false;
  }
}

/** Write via a temp file + rename, so a crash leaves the old or the new file, never half of one. */
function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, "w");
    fs.writeFileSync(fd, text);
    try {
      fs.fsyncSync(fd);
    } catch {
      /* not every filesystem supports fsync */
    }
    fs.closeSync(fd);
    fd = null;
    renameWithRetry(tmp, file);
  } catch (e) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* best effort */
    }
    throw e;
  }
}

/** A plain relative path with forward slashes: no absolute paths, drive letters, "..", "." or empty segments. */
function isSafeRel(rel) {
  if (typeof rel !== "string" || !rel || rel.length > 512) return false;
  if (/[\\:\0]/.test(rel) || rel.startsWith("/")) return false;
  return rel.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** Strictly inside `parent` (not equal to it). */
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return !!rel && rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel);
}

/** Absolute path for a data-relative path, refusing anything that would land outside the data folder. */
function abs(dataDir, rel) {
  if (!isSafeRel(rel)) throw new Error(`unsafe path in restore journal: ${String(rel).slice(0, 120)}`);
  const p = path.join(dataDir, ...rel.split("/"));
  if (!isInside(dataDir, p)) throw new Error(`path escapes the data folder: ${rel}`);
  return p;
}

function samePath(a, b) {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function parentRel(rel) {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}

/** Folders (data-relative, outermost first) that would have to be created for `relDir` to exist. */
function missingDirs(dataDir, relDir) {
  const out = [];
  let cur = relDir;
  while (cur && !lexists(abs(dataDir, cur))) {
    out.unshift(cur);
    cur = parentRel(cur);
  }
  return out;
}

function makeDirs(dataDir, made) {
  for (const rel of made || []) {
    try {
      fs.mkdirSync(abs(dataDir, rel));
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw e;
    }
  }
}

/** Undo makeDirs: remove the folders a step created, deepest first, only while they are empty. */
function removeMadeDirs(dataDir, made) {
  for (const rel of [...(made || [])].reverse()) {
    try {
      fs.rmdirSync(abs(dataDir, rel));
    } catch {
      /* not empty or already gone — leave it */
    }
  }
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(
    d.getSeconds(),
  )}`;
}

function uniqueSafetyName(dataDir) {
  const base = `${SAFETY_PREFIX}${stamp()}`;
  if (!lexists(path.join(dataDir, base))) return base;
  for (let n = 2; n < 1000; n++) {
    if (!lexists(path.join(dataDir, `${base}-${n}`))) return `${base}-${n}`;
  }
  throw new Error("could not pick a name for the safety copy");
}

function message(e) {
  return String((e && e.message) || e || "unknown error").slice(0, 300);
}

function validId(id) {
  return typeof id === "string" && ID_RE.test(id) && id !== "." && id !== "..";
}

function stagingDirFor(dataDir, stagingId) {
  return path.join(dataDir, WORK_DIR, `restore-${stagingId}`);
}

function pendingRestorePath(userDataDir) {
  return path.join(userDataDir, MARKER_FILE);
}

function hasPendingRestore(userDataDir) {
  try {
    return fs.statSync(pendingRestorePath(userDataDir)).isFile();
  } catch {
    return false;
  }
}

/* ───────────────────────────── plan ───────────────────────────── */

function readPlan(stagingDir, stagingId) {
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(path.join(stagingDir, PLAN_FILE), "utf8"));
  } catch (e) {
    throw new RestoreSwapError(
      e && e.code === "ENOENT"
        ? "the prepared restore is missing (it may have been discarded)"
        : "the restore plan could not be read",
    );
  }
  if (!plan || typeof plan !== "object" || plan.version !== 1) {
    throw new RestoreSwapError("the restore plan has a format this version does not know");
  }
  if (plan.stagingId !== stagingId) throw new RestoreSwapError("the restore plan belongs to a different restore");
  if (!Array.isArray(plan.items) || plan.items.length === 0) {
    throw new RestoreSwapError("the restore plan lists nothing to restore");
  }
  return plan;
}

/**
 * Check every item before anything moves. Returns normalised items; throws RestoreSwapError
 * (nothing changed) on the first problem.
 */
function validatePlan(plan, stagingDir) {
  const bad = (m) => new RestoreSwapError(m);
  const rels = new Set();
  const stagedSeen = [];
  const items = [];
  for (const raw of plan.items) {
    if (!raw || typeof raw !== "object") throw bad("an item in the restore plan is malformed");
    const { rel, staged, kind } = raw;
    if (!isSafeRel(rel) || !ALLOWED_ITEMS.has(rel)) {
      throw bad(`"${String(rel).slice(0, 80)}" is not something a restore may replace`);
    }
    if (ALLOWED_ITEMS.get(rel) !== kind) throw bad(`"${rel}" must be restored as a ${ALLOWED_ITEMS.get(rel)}`);
    if (rels.has(rel)) throw bad(`"${rel}" is listed twice`);
    rels.add(rel);

    if (!isSafeRel(staged) || staged === PLAN_FILE) throw bad(`the staged copy of "${rel}" is outside the restore folder`);
    const stagedAbs = path.join(stagingDir, ...staged.split("/"));
    if (!isInside(stagingDir, stagedAbs)) throw bad(`the staged copy of "${rel}" is outside the restore folder`);
    for (const other of stagedSeen) {
      if (other === staged || other.startsWith(`${staged}/`) || staged.startsWith(`${other}/`)) {
        throw bad(`two staged copies overlap ("${other}" and "${staged}")`);
      }
    }
    stagedSeen.push(staged);

    const carry = raw.carry == null ? [] : raw.carry;
    if (!Array.isArray(carry) || (carry.length > 0 && kind !== "dir") || !carry.every(isSafeRel)) {
      throw bad(`the files to keep for "${rel}" are malformed`);
    }

    let st = null;
    try {
      st = fs.lstatSync(stagedAbs);
    } catch (e) {
      if (!e || (e.code !== "ENOENT" && e.code !== "ENOTDIR")) throw e;
    }
    // lstat, so a staged symlink fails both checks: a restore never points live data elsewhere.
    if (st && (kind === "dir" ? !st.isDirectory() : !st.isFile())) {
      throw bad(`the staged copy of "${rel}" is not a ${kind === "dir" ? "folder" : "file"}`);
    }
    if (!st && kind === "file") throw bad(`the staged copy of "${rel}" is missing`);
    items.push({ rel, staged, kind, carry: [...new Set(carry)], hasStaged: !!st });
  }
  return items;
}

/* ───────────────────────────── results ───────────────────────────── */

function writeResult(dataDir, result, log) {
  try {
    writeFileAtomic(path.join(dataDir, RESULT_FILE), JSON.stringify(result, null, 2));
  } catch (e) {
    log(`could not write ${RESULT_FILE}: ${message(e)}`);
  }
  return result;
}

function writeInfo(dataDir, journal, log, extra) {
  const info = {
    kind: "ranknest-restore-safety-copy",
    note:
      "RanknestAI moved the data in this folder aside when it restored a backup. It is kept so the " +
      "restore can be undone by hand; delete it (or use Settings → Storage & cleanup) once you are happy.",
    stagingId: journal.stagingId,
    backupCreatedAt: journal.backupCreatedAt,
    backupAppVersion: journal.backupAppVersion,
    startedAt: journal.startedAt,
    items: journal.items,
    ...extra,
  };
  try {
    writeFileAtomic(path.join(dataDir, journal.safetyDir, INFO_FILE), JSON.stringify(info, null, 2));
  } catch (e) {
    log(`could not write ${INFO_FILE}: ${message(e)}`);
  }
}

/** True when a safety folder holds nothing but our own bookkeeping (and empty folders). */
function onlyBookkeeping(dir, root = true) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!onlyBookkeeping(path.join(dir, e.name), false)) return false;
    } else if (!(root && (e.name === JOURNAL_FILE || e.name === INFO_FILE || e.name.includes(".tmp-")))) {
      return false;
    }
  }
  return true;
}

/* ───────────────────────────── journal ───────────────────────────── */

function journalSaver(dataDir, journal) {
  const file = path.join(dataDir, journal.safetyDir, JOURNAL_FILE);
  return () => {
    journal.updatedAt = new Date().toISOString();
    writeFileAtomic(file, JSON.stringify(journal, null, 2));
  };
}

function describe(s) {
  if (s.op === "out") return `move aside ${s.from} → ${s.to}`;
  if (s.op === "in") return `move in ${s.from} → ${s.to}`;
  if (s.op === "mkdir") return `create empty ${s.path}`;
  return `keep ${s.path}`;
}

/**
 * Undo one step. Whether a step took effect is read from the disk, not only from its status,
 * so a step the process died in the middle of (journal says "pending") is handled correctly.
 */
function undoStep(dataDir, s) {
  if (s.status === "undone") return;
  // Nothing here deletes a folder tree or a file that could hold anything but what the swap itself
  // put there: an undo that finds unexpected content fails loudly and leaves it alone instead.
  if (s.op === "carry") {
    const p = abs(dataDir, s.path);
    // Only remove our own copy. A file that was already there came from the staging copy (it
    // travels back to staging with its folder); one that differs from the source is not ours.
    if (s.created && s.saved && lexists(p)) {
      const src = abs(dataDir, s.saved);
      if (isRegularFile(src) && isRegularFile(p) && fs.readFileSync(src).equals(fs.readFileSync(p))) fs.rmSync(p);
    }
  } else if (s.op === "mkdir") {
    const p = abs(dataDir, s.path);
    if (lexists(p)) fs.rmdirSync(p); // the empty folder we created; ENOTEMPTY means someone else wrote there
  } else if (s.op === "out" || s.op === "in") {
    const from = abs(dataDir, s.from);
    const to = abs(dataDir, s.to);
    const fromThere = lexists(from);
    const toThere = lexists(to);
    if (toThere && !fromThere) {
      const made = missingDirs(dataDir, parentRel(s.from));
      makeDirs(dataDir, made);
      renameWithRetry(to, from);
    } else if (toThere && fromThere) {
      throw new Error(`cannot put ${s.from} back: something else is in its place`);
    } else if (!toThere && !fromThere && s.status === "done") {
      throw new Error(`cannot put ${s.from} back: ${s.to} is missing`);
    }
    // !toThere && fromThere: never happened (or already undone) — nothing to do.
  }
  removeMadeDirs(dataDir, s.made);
  s.status = "undone";
}

/** Undo every step in reverse. Keeps going past a failed undo so as much as possible goes back. */
function rollback(dataDir, journal, save, log) {
  journal.state = "rolling-back";
  const trySave = () => {
    try {
      save();
    } catch (e) {
      log(`could not update the restore journal: ${message(e)}`);
    }
  };
  trySave();
  const errors = [];
  for (let i = journal.steps.length - 1; i >= 0; i--) {
    const s = journal.steps[i];
    if (s.status === "undone") continue;
    try {
      undoStep(dataDir, s);
      log(`rolled back: ${describe(s)}`);
    } catch (e) {
      errors.push(`${describe(s)}: ${message(e)}`);
      log(`ROLLBACK FAILED: ${describe(s)}: ${message(e)}`);
    }
    trySave();
  }
  journal.state = errors.length ? "rollback-failed" : "rolled-back";
  if (errors.length) journal.rollbackErrors = errors;
  trySave();
  if (!errors.length) {
    const safety = path.join(dataDir, journal.safetyDir);
    try {
      if (onlyBookkeeping(safety)) {
        fs.rmSync(safety, { recursive: true, force: true });
        log(`removed the empty safety folder ${journal.safetyDir}`);
      }
    } catch (e) {
      log(`could not remove ${journal.safetyDir}: ${message(e)}`);
    }
  }
  return errors;
}

function rollbackFailedResult(journal, reason) {
  return {
    ok: false,
    at: new Date().toISOString(),
    backupCreatedAt: journal.backupCreatedAt,
    safetyDir: journal.safetyDir,
    error:
      `${reason} Some of your previous data could not be put back automatically. Nothing was deleted: ` +
      `it is in the "${journal.safetyDir}" folder inside your data folder.`,
  };
}

/** After a completed swap: describe the safety copy, record success, drop the staging folder. */
function finalize(dataDir, journal, save, log) {
  const at = new Date().toISOString();
  writeInfo(dataDir, journal, log, { completedAt: at });
  const result = writeResult(
    dataDir,
    { ok: true, at, backupCreatedAt: journal.backupCreatedAt, safetyDir: journal.safetyDir },
    log,
  );
  try {
    if (!STAGING_REL_RE.test(journal.stagingRel)) throw new Error(`unexpected staging path ${journal.stagingRel}`);
    fs.rmSync(abs(dataDir, journal.stagingRel), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    log(`removed the staging folder ${journal.stagingRel}`);
  } catch (e) {
    log(`could not remove the staging folder: ${message(e)}`);
  }
  journal.finalized = true;
  try {
    save();
  } catch (e) {
    log(`could not update the restore journal: ${message(e)}`);
  }
  log(`restore complete — the replaced data is in ${journal.safetyDir}`);
  return result;
}

/* ───────────────────────────── swap ───────────────────────────── */

function runSwap({ dataDir, stagingDir, plan, items, log, onStep }) {
  const safetyName = uniqueSafetyName(dataDir);
  const safetyAbs = path.join(dataDir, safetyName);
  fs.mkdirSync(safetyAbs); // not recursive: must be new
  const stagingRel = path.relative(dataDir, stagingDir).split(path.sep).join("/");
  const journal = {
    version: 1,
    kind: "ranknest-restore-journal",
    state: "running",
    finalized: false,
    stagingId: plan.stagingId,
    stagingRel,
    safetyDir: safetyName,
    backupCreatedAt: plan.backupCreatedAt,
    backupAppVersion: plan.backupAppVersion,
    startedAt: new Date().toISOString(),
    recoveryAttempts: 0,
    items: items.map((it) => ({ rel: it.rel, kind: it.kind, replaced: lexists(abs(dataDir, it.rel)) })),
    steps: [],
  };
  const save = journalSaver(dataDir, journal);
  try {
    save();
  } catch (e) {
    // Nothing has moved yet: take the empty safety folder away again and report.
    try {
      fs.rmSync(safetyAbs, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    throw e;
  }
  writeInfo(dataDir, journal, log);
  // Pessimistic placeholder: if the process dies before the real result lands, the app still
  // says something true on the next launch (recovery overwrites it with what it did).
  writeResult(
    dataDir,
    {
      ok: false,
      at: journal.startedAt,
      backupCreatedAt: journal.backupCreatedAt,
      error: "RanknestAI closed before the restore finished. Your previous data is being put back.",
    },
    log,
  );
  log(`swapping ${items.length} item(s); replaced data goes to ${safetyName}`);

  const run = (step, fn) => {
    step.status = "pending";
    journal.steps.push(step);
    save(); // write-ahead: the journal names the step before the disk changes
    fn();
    step.status = "done";
    save();
    log(`${describe(step)} ✓`);
    if (onStep) onStep({ ...step }, journal);
  };

  try {
    for (const item of items) {
      const rel = item.rel;
      const saved = `${safetyName}/${rel}`;
      if (lexists(abs(dataDir, rel))) {
        const made = missingDirs(dataDir, parentRel(saved));
        run({ op: "out", rel, from: rel, to: saved, made }, () => {
          makeDirs(dataDir, made);
          renameWithRetry(abs(dataDir, rel), abs(dataDir, saved));
        });
      }
      if (lexists(abs(dataDir, rel))) throw new Error(`${rel} is still in place after moving it aside`);

      const made = missingDirs(dataDir, parentRel(rel));
      if (item.hasStaged) {
        const from = `${stagingRel}/${item.staged}`;
        if (!lexists(abs(dataDir, from))) throw new Error(`the staged copy of ${rel} disappeared`);
        run({ op: "in", rel, from, to: rel, made }, () => {
          makeDirs(dataDir, made);
          renameWithRetry(abs(dataDir, from), abs(dataDir, rel));
        });
      } else {
        // The backup had no such folder: restore it as empty, as the plan promises.
        run({ op: "mkdir", rel, path: rel, made }, () => {
          makeDirs(dataDir, made);
          fs.mkdirSync(abs(dataDir, rel));
        });
      }

      for (const file of item.carry) {
        const src = abs(dataDir, `${saved}/${file}`);
        if (!isRegularFile(src)) continue; // nothing of this machine's to keep
        const dst = `${rel}/${file}`;
        const madeC = missingDirs(dataDir, parentRel(dst));
        const step = { op: "carry", rel, path: dst, saved: `${saved}/${file}`, created: !lexists(abs(dataDir, dst)), made: madeC };
        run(step, () => {
          makeDirs(dataDir, madeC);
          fs.copyFileSync(src, abs(dataDir, dst));
        });
      }
    }
    journal.state = "done";
    save();
  } catch (e) {
    const reason = message(e);
    log(`swap failed: ${reason} — rolling back`);
    journal.error = reason;
    const errors = rollback(dataDir, journal, save, log);
    const result = errors.length
      ? rollbackFailedResult(journal, `The restore couldn't finish (${reason}).`)
      : {
          ok: false,
          at: new Date().toISOString(),
          backupCreatedAt: journal.backupCreatedAt,
          error: `The restore couldn't finish (${reason}), so your previous data was put back exactly as it was.`,
        };
    return writeResult(dataDir, result, log);
  }
  return finalize(dataDir, journal, save, log);
}

/**
 * Finish whatever a previous launch left half done: a swap that died mid-way (or whose rollback
 * died) is rolled back; a swap that completed but was not finalised is finalised. Returns the
 * RestoreResult it wrote, or null when there was nothing to do.
 */
function recoverInterrupted(dataDir, log) {
  let names;
  try {
    names = fs.readdirSync(dataDir);
  } catch {
    return null;
  }
  let last = null;
  for (const name of names.filter((n) => SAFETY_RE.test(n)).sort()) {
    let journal;
    try {
      journal = JSON.parse(fs.readFileSync(path.join(dataDir, name, JOURNAL_FILE), "utf8"));
    } catch {
      continue; // no journal: an older safety copy, or one made by hand
    }
    if (!journal || journal.version !== 1 || journal.safetyDir !== name || !Array.isArray(journal.steps)) continue;
    const save = journalSaver(dataDir, journal);
    try {
      if (journal.state === "done") {
        if (!journal.finalized) {
          log(`finishing the restore recorded in ${name}`);
          last = finalize(dataDir, journal, save, log);
        }
        continue;
      }
      // Only crash states are rolled back automatically: in those the server has not run since
      // the swap started. After "rollback-failed" it has, so moving folders again could bury what
      // the user did since — that one is left for a person, with the result naming the folder.
      if (journal.state !== "running" && journal.state !== "rolling-back") continue;
      if ((journal.recoveryAttempts || 0) >= MAX_RECOVERY_ATTEMPTS) {
        journal.state = "rollback-failed";
        save();
        log(`giving up on rolling back ${name} after ${journal.recoveryAttempts} attempts`);
        last = writeResult(dataDir, rollbackFailedResult(journal, "RanknestAI closed before the restore finished."), log);
        continue;
      }

      journal.recoveryAttempts = (journal.recoveryAttempts || 0) + 1;
      save(); // count the attempt first, so a rollback that crashes the process cannot loop forever
      log(`restore in ${name} was interrupted (state ${journal.state}) — rolling back, attempt ${journal.recoveryAttempts}`);
      const errors = rollback(dataDir, journal, save, log);
      last = writeResult(
        dataDir,
        errors.length
          ? rollbackFailedResult(journal, "RanknestAI closed before the restore finished.")
          : {
              ok: false,
              at: new Date().toISOString(),
              backupCreatedAt: journal.backupCreatedAt,
              error:
                "RanknestAI closed before the restore finished, so your previous data was put back exactly as it " +
                "was. You can run the restore again.",
            },
        log,
      );
    } catch (e) {
      log(`could not recover the restore in ${name}: ${message(e)}`);
    }
  }
  return last;
}

/* ───────────────────────────── public API ───────────────────────────── */

/**
 * Called by the launcher when the user presses "Restart now". Checks the staged restore is
 * complete and valid (so a broken one is reported before the app restarts), then records it in
 * <userDataDir>/pending-restore.json (the launcher's own folder), outside the data folder, which is what gets replaced.
 * Throws an Error with a readable message when the restore cannot be applied.
 */
function writePendingRestore({ userDataDir, dataDir, stagingId } = {}) {
  if (!userDataDir || !dataDir) throw new TypeError("userDataDir and dataDir are required");
  if (!validId(stagingId)) throw new Error("Invalid restore id.");
  const root = path.resolve(dataDir);
  const stagingDir = stagingDirFor(root, stagingId);
  try {
    validatePlan(readPlan(stagingDir, stagingId), stagingDir);
  } catch (e) {
    throw new Error(`This restore can't be applied: ${message(e)}.`);
  }
  const marker = { stagingId, stagingDir, dataDir: root, at: new Date().toISOString() };
  fs.mkdirSync(userDataDir, { recursive: true });
  writeFileAtomic(pendingRestorePath(userDataDir), JSON.stringify(marker, null, 2));
  return marker;
}

/**
 * Run on launch before the server starts. Rolls back any swap a previous launch left half done,
 * then applies the pending restore, if any. Never leaves the live data half swapped.
 *
 * @param {{ userDataDir: string, dataDir: string, log?: (line: string) => void,
 *           onStep?: (step: object, journal: object) => void }} opts
 *   `onStep` is test instrumentation: called after every journaled step, so a test can make a
 *   step fail (throw) or kill the process to simulate a crash.
 * @returns {object|null} the RestoreResult written to <dataDir>/.restore-result.json, or null
 *   when there was nothing pending.
 */
function applyPendingRestore({ userDataDir, dataDir, log, onStep } = {}) {
  if (!userDataDir || !dataDir) throw new TypeError("userDataDir and dataDir are required");
  const root = path.resolve(dataDir);
  const say = (line) => {
    try {
      if (log) log(line);
    } catch {
      /* logging must never stop a restore */
    }
  };

  let result = null;
  try {
    result = recoverInterrupted(root, say);
  } catch (e) {
    say(`recovery check failed: ${message(e)}`);
  }

  const markerPath = pendingRestorePath(userDataDir);
  if (!lexists(markerPath)) return result;

  let marker = null;
  try {
    marker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
  } catch {
    marker = null;
  }
  // Drop the marker before anything moves: whatever happens next, the next launch must not retry.
  try {
    withRetry(() => fs.rmSync(markerPath, { force: true })); // rmSync's own maxRetries needs recursive
  } catch (e) {
    say(`could not remove ${MARKER_FILE}: ${message(e)} — not restoring, to avoid a restart loop`);
    return writeResult(
      root,
      {
        ok: false,
        at: new Date().toISOString(),
        error: "The restore couldn't start because its restart request couldn't be cleared. Nothing was changed.",
      },
      say,
    );
  }
  say(`pending restore found (${marker && typeof marker.stagingId === "string" ? marker.stagingId : "unreadable"})`);

  const fail = (reason, extra) =>
    writeResult(
      root,
      { ok: false, at: new Date().toISOString(), ...extra, error: `The restore couldn't start: ${reason}. Nothing was changed.` },
      say,
    );

  if (!marker || typeof marker !== "object" || !validId(marker.stagingId)) {
    return fail("the restart request is unreadable");
  }
  if (typeof marker.dataDir !== "string" || !samePath(marker.dataDir, root)) {
    say(`marker is for ${String(marker.dataDir)}, the data folder is ${root} — not swapping`);
    return writeResult(
      root,
      {
        ok: false,
        at: new Date().toISOString(),
        error:
          "This restore was prepared for a different data folder, so it was not applied. Nothing was changed. " +
          "Run the restore again from Settings → Backup & restore.",
      },
      say,
    );
  }

  const stagingDir = stagingDirFor(root, marker.stagingId);
  let plan = null;
  let items;
  try {
    plan = readPlan(stagingDir, marker.stagingId);
    items = validatePlan(plan, stagingDir);
  } catch (e) {
    say(`restore plan rejected: ${message(e)}`);
    return fail(e instanceof RestoreSwapError ? e.message : `unexpected error (${message(e)})`, {
      backupCreatedAt: plan ? plan.backupCreatedAt : undefined,
    });
  }

  try {
    return runSwap({ dataDir: root, stagingDir, plan, items, log: say, onStep });
  } catch (e) {
    // Only reachable before the first rename (safety folder or journal could not be created).
    say(`restore could not start: ${message(e)}`);
    return fail(message(e), { backupCreatedAt: plan.backupCreatedAt });
  }
}

module.exports = {
  applyPendingRestore,
  writePendingRestore,
  hasPendingRestore,
  pendingRestorePath,
  MARKER_FILE,
  RESULT_FILE,
  JOURNAL_FILE,
  INFO_FILE,
  /** The file areas' folders (FILE_AREAS rels). */
  FILE_AREA_RELS,
  /** Exposed for the unit tests only. */
  _internal: { renameWithRetry, isSafeRel, validatePlan, readPlan, recoverInterrupted, ALLOWED_ITEMS, FILE_AREA_RELS },
};
