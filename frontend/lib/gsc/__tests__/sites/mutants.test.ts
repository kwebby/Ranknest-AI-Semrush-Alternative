// Shows that account.test.ts catches what it's for. Each protection is taken out of a scratch copy of
// the app's code, one at a time, and the tests run on that. The tests named for it here must fail.
// With nothing taken out, every test passes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const gsc = path.resolve(here, "../..");
const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-mutants-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

interface Mutant {
  without: string;
  file: "store" | "service" | "google";
  /** [what's in the file exactly once, what replaces it] */
  swap: [string, string][];
  /** Every one of these has to fail. */
  fails: string[];
  /** Another file changed with it, when one protection backs up another. */
  also?: { file: "store" | "service" | "google"; swap: [string, string][] };
}

/** A race test's name for each kind of change. */
const both = (name: string) => [`a disconnect ${name}`, `an account switch ${name}`];

/** Every way a renewal can fail, for a test's name. */
const NO_ANSWER = ["no network", "no DNS", "a timeout", "a 500", "a 503", "a 502 that's cut off", "an answer that's cut off", "an answer that isn't JSON"];
const REFUSALS = ["invalid_grant", "a 401", "a 403", "a 429", "a 400 that's cut off"];
const offline = NO_ANSWER.map((w) => `offline: with ${w}, it uses the saved list, saves nothing, and asks again each time`);
const noList = NO_ANSWER.map((w) => `no list: with ${w} and no saved list, it's 503, never unknown`);
const ended = REFUSALS.map((w) => `ended: with ${w}, it's 503 even with a saved list, and nothing is saved`);

const MUTANTS: Mutant[] = [
  {
    without: "using the saved list when Google can't be reached (as it was)",
    file: "service",
    swap: [['    if (renewalFailure(err) !== "unreachable") throw err;', '    if (err) throw err;']],
    fails: [...offline, "works again as soon as Google does"],
  },
  {
    without: "stopping when Google says the sign-in has ended",
    file: "service",
    swap: [['    if (renewalFailure(err) !== "unreachable") throw err;\n', ""]],
    fails: ended,
  },
  {
    without: "telling a refusal from no answer by its status",
    file: "google",
    swap: [['status >= 400 && status < 500 ? "refused" : "unreachable"', '"refused"']],
    fails: [...offline, "marks the error without changing it, for everything else that catches it"],
  },
  {
    without: "knowing the status before the answer's text is read",
    file: "google",
    swap: [["    status = res.status;\n", "    if (res.ok) status = res.status;\n"]],
    fails: ended,
  },
  {
    without: "leaving the error as it was",
    file: "google",
    swap: [["      Object.defineProperty(err, RENEWAL_FAILURE,", '      (err as Error).message = `Google: ${(err as Error).message}`;\n      Object.defineProperty(err, RENEWAL_FAILURE,']],
    fails: ["marks the error without changing it, for everything else that catches it"],
  },
  {
    without: "asking Google again after a failed renewal",
    file: "service",
    swap: [["await keep(lastSaved, false);", "await keep(lastSaved);"]],
    fails: offline,
  },
  {
    without: "failing when a renewal fails with no saved list",
    file: "service",
    swap: [["    if (result?.unchecked) throw err;\n", ""]],
    fails: noList,
  },
  {
    without: "saying that an empty list wasn't checked",
    file: "service",
    swap: [["...(properties.length ? {} : { unchecked: true })", ""]],
    fails: [...noList, "no list: with no saved list, a named site is 503, never unknown, and the picker still works"],
  },
  {
    without: "taking a turn to read the saved list",
    file: "service",
    swap: [["const result = await keep(lastSaved, false);", "const result = await lastSaved();"]],
    fails: both("waits while the saved list is read after a renewal that can't reach Google"),
  },
  {
    without: "checking the sign-in before a renewal is saved",
    file: "google",
    swap: [["    if (signInCount() !== signIn) return null;\n", ""]],
    fails: [
      ...both("during a renewal isn't undone, and the old token isn't used"),
      ...both("while a renewal reads the sign-in isn't undone, and the old token isn't used"),
      ...both("during a site list request's renewal starts the request again"),
    ],
  },
  {
    without: "reading the count before the sign-in, in getAccessToken",
    file: "google",
    swap: [
      ["  const signIn = signInCount();\n  const tokens = await readTokens();", "  const tokens = await readTokens();\n  const signIn = signInCount();"],
    ],
    fails: both("while a renewal reads the sign-in isn't undone, and the old token isn't used"),
  },
  {
    without: "taking turns",
    file: "store",
    swap: [["const turn = state.last.then(work);", "const turn = work();"]],
    // The site list's second check (for a sign-in written straight to the store) also catches one of
    // these without turns, so it's taken out too: service.ts, in its own copy.
    also: { file: "service", swap: [["      // Again: a sign-in written straight to the store (writeTokens) doesn't wait for this turn.\n      if (signInCount() !== signIn) return null;\n", ""]] },
    fails: [
      ...both("while a renewal is being saved isn't undone"),
      ...both("while the list is being saved leaves none of it behind"),
      ...both("while the list is being saved to the file leaves none of it behind"),
      "that begins while another account's sign-in is being saved never keeps the old list",
    ],
  },
  {
    without: "carrying on after a turn fails",
    file: "store",
    swap: [["state.last = turn.catch(() => undefined);", "state.last = turn;\n  turn.catch(() => undefined);"]],
    fails: ["carry on after one of them fails"],
  },
  {
    without: "checking the sign-in before a site list is kept",
    file: "service",
    // Both checks in the turn: before the answer, and the one after it for a sign-in written straight to the store.
    swap: [["      if (signInCount() !== signIn) return null;\n      const result", "      const result"], ["      // Again: a sign-in written straight to the store (writeTokens) doesn't wait for this turn.\n      if (signInCount() !== signIn) return null;\n", ""]],
    fails: [
      ...both("during a site list request never returns, saves or remembers the old list"),
      ...both("during a site list request that fails never returns or remembers the old list"),
      ...both("while a site list request reads the sign-in never returns, saves or remembers the old list"),
      ...both("after a renewal that can't reach Google, before the saved list is read, never uses the old list"),
      "doesn't remember 'not connected' when the user signs in while it checks",
      "starts again only once, then answers with no sites and remembers nothing",
    ],
  },
  {
    // Either check is enough on its own.
    without: "both checks of the sign-in after a renewal can't reach Google",
    file: "service",
    swap: [
      ["    if (signInCount() !== signIn) return null;\n    if (renewalFailure(err)", "    if (renewalFailure(err)"],
      ["      if (signInCount() !== signIn) return null;\n      const result", "      const result"],
      ["      // Again: a sign-in written straight to the store (writeTokens) doesn't wait for this turn.\n      if (signInCount() !== signIn) return null;\n", ""],
    ],
    fails: both("during a renewal that can't reach Google never uses the old list"),
  },
  {
    without: "reading the count before isConnected()",
    file: "service",
    swap: [
      ["  const signIn = signInCount();\n", "  let signIn = signInCount();\n"],
      ["    token = await getAccessToken();\n  } catch", "    token = await getAccessToken();\n    signIn = signInCount();\n  } catch"],
      ["    if (!(await isConnected())) return await keep(", "    const ok = await isConnected();\n    signIn = signInCount();\n    if (!ok) return await keep("],
    ],
    fails: [
      ...both("while a site list request reads the sign-in never returns, saves or remembers the old list"),
      "doesn't remember 'not connected' when the user signs in while it checks",
    ],
  },
  {
    without: "starting again when the last sign-in's renewal fails",
    file: "service",
    swap: [["    if (signInCount() !== signIn) return null;\n    if (renewalFailure(err)", "    if (renewalFailure(err)"]],
    fails: both("during a renewal that then fails doesn't fail the site list request"),
  },
  {
    without: "starting again at all",
    file: "service",
    swap: [["(await listForSignIn()) ?? (await listForSignIn()) ??", "(await listForSignIn()) ??"]],
    fails: ["an account switch during a site list request never returns, saves or remembers the old list", "doesn't remember 'not connected' when the user signs in while it checks"],
  },
  {
    without: "stopping after two tries",
    file: "service",
    swap: [["(await listForSignIn()) ?? (await listForSignIn()) ??", "(await listForSignIn()) ?? (await listForSignIn()) ?? (await listForSignIn()) ??"]],
    fails: ["starts again only once, then answers with no sites and remembers nothing"],
  },
  {
    without: "counting sign-ins and disconnects",
    file: "store",
    swap: [["(globalThis as Record<string, unknown>)[SIGN_IN_KEY] ??= { count: 0, last: Promise.resolve() }) as SignInState;", "(globalThis as Record<string, unknown>)[SIGN_IN_KEY] ??= { get count() { return 0; }, set count(_: number) {}, last: Promise.resolve() }) as SignInState;"]],
    fails: [...both("during a renewal isn't undone, and the old token isn't used"), ...both("during a site list request never returns, saves or remembers the old list")],
  },
  {
    without: "raising the count only after the new sign-in is saved",
    file: "store",
    swap: [
      // writeTokens moves the count on for another sign-in, after saving it (saveSignIn only when it didn't).
      ["  if (another) await forgetSignInSites();\n  await writeJson(TOKENS_FILE, tokens);\n  forgetPropertyList();\n  if (another) signInState().count += 1;", "  if (another) await forgetSignInSites();\n  if (another) signInState().count += 1;\n  await writeJson(TOKENS_FILE, tokens);\n  forgetPropertyList();"],
    ],
    fails: ["that begins while another account's sign-in is being saved never keeps the old list"],
  },
  {
    without: "leaving renewals uncounted",
    file: "store",
    swap: [["  await writeJson(TOKENS_FILE, tokens);\n  forgetPropertyList();", "  await writeJson(TOKENS_FILE, tokens);\n  signInState().count += 1;\n  forgetPropertyList();"]],
    fails: ["is kept, and so is the count, when a sign-in is renewed", "is listed once by a request that also renews the sign-in"],
  },
  {
    without: "keeping the list when a sign-in is renewed",
    file: "store",
    swap: [["  await writeJson(TOKENS_FILE, tokens);\n  forgetPropertyList();", "  await writeJson(TOKENS_FILE, tokens);\n  await clearSites();\n  forgetPropertyList();"]],
    fails: ["is kept, and so is the count, when a sign-in is renewed", "is kept when a renewal has no email, as an old sign-in does"],
  },
  {
    without: "clearing the list when another account signs in",
    file: "store",
    swap: [["tokens.email)) await clearSites();", "tokens.email)) await Promise.resolve();"]],
    fails: [
      "is cleared from both places when another account signs in",
      "is cleared from both places when the new sign-in has no email",
      "is cleared from both places when the last sign-in had no email",
      "is cleared from both places when neither has an email",
      "clears the last account's list when another signs in",
      "is cleared from the file when there's no database",
    ],
  },
  {
    without: "clearing the list when an email isn't known",
    file: "store",
    swap: [["      if (!sameGoogleAccount((await readTokens())?.email, tokens.email)) await clearSites();", "      const last = (await readTokens())?.email;\n      if (last && tokens.email && !sameGoogleAccount(last, tokens.email)) await clearSites();"]],
    fails: [
      "is cleared from both places when the new sign-in has no email",
      "is cleared from both places when the last sign-in had no email",
      "is cleared from both places when neither has an email",
    ],
  },
  {
    without: "keeping the list when the same account signs in again",
    file: "store",
    swap: [["      if (!sameGoogleAccount((await readTokens())?.email, tokens.email)) await clearSites();", "      void sameGoogleAccount;\n      await clearSites();"]],
    fails: ["is kept when the same account signs in again, however its email is written", "keeps the list when Drive is approved for the same account"],
  },
  {
    without: "clearing the list before the new sign-in is saved",
    file: "store",
    swap: [
      [
        "      if (!sameGoogleAccount((await readTokens())?.email, tokens.email)) await clearSites();\n      await writeTokens(tokens);",
        "      const same = sameGoogleAccount((await readTokens())?.email, tokens.email);\n      await writeTokens(tokens);\n      if (!same) await clearSites();",
      ],
    ],
    fails: ["is cleared before the new sign-in is saved", "stops another account's sign-in when the database refuses to delete it"],
  },
  {
    without: "clearing the list on a disconnect",
    file: "store",
    swap: [["      await clearSites().catch((err)", "      await Promise.resolve().catch((err)"]],
    fails: ["is cleared from both places by a disconnect, with the remembered one"],
  },
  {
    without: "disconnecting anyway when the list can't be cleared",
    file: "store",
    swap: [["      await clearSites().catch((err) => console.error(\"[gsc] the saved site list couldn't be cleared:\", String((err as Error)?.message ?? err).slice(0, 200)));", "      await clearSites();"]],
    fails: ["doesn't stop a disconnect when it can't be cleared, and the next sign-in has to clear it"],
  },
  {
    without: "clearing the database's copy",
    file: "store",
    swap: [["    await db.query(\"DELETE FROM gsc_store WHERE key=$1\", [storeKey(SITES_FILE)]);\n", ""]],
    fails: ["is cleared from both places by a disconnect, with the remembered one"],
  },
  {
    without: "clearing the file",
    file: "store",
    swap: [["  await fs.rm(SITES_FILE, { force: true });\n", ""]],
    fails: ["is cleared from both places when another account signs in", "is cleared from both places by a disconnect, with the remembered one", "is cleared from the file when there's no database"],
  },
  {
    without: "checking that the database's copy has gone",
    file: "store",
    swap: [["    if (rows.length) throw new Error(\"the saved site list is still in the database\");\n", "    void rows;\n"]],
    fails: ["stops another account's sign-in when the database says it deleted it but didn't", "doesn't stop a disconnect when it can't be cleared, and the next sign-in has to clear it"],
  },
  {
    without: "noticing that the database couldn't delete it",
    file: "store",
    swap: [["    await db.query(\"DELETE FROM gsc_store WHERE key=$1\", [storeKey(SITES_FILE)]);\n    const { rows } = await db.query(\"SELECT 1 FROM gsc_store WHERE key=$1\", [storeKey(SITES_FILE)]);", "    await dbDelete(storeKey(SITES_FILE));\n    const { rows } = await db.query(\"SELECT 1 FROM gsc_store WHERE key=$1\", [storeKey(SITES_FILE)]).catch(() => ({ rows: [] }));"]],
    fails: ["stops another account's sign-in when the database can't say whether it's gone"],
  },
];

/** Every test's result, by name. */
function run(dir: string | null): Promise<Map<string, boolean>> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.MUTANT_DIR;
    delete env.NODE_TEST_CONTEXT;
    if (dir) env.MUTANT_DIR = dir;
    const child = spawn(process.execPath, ["--test-reporter=tap", path.join(here, "run.mjs"), "account"], { env });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", () => {
      const results = new Map<string, boolean>();
      for (const m of out.matchAll(/^ +(not ok|ok) \d+ - (.*)$/gm)) {
        if (results.has(m[2])) return reject(new Error(`two tests are called ${m[2]}`));
        results.set(m[2], m[1] === "ok");
      }
      resolve(results);
    });
  });
}

const full = run(null);
it("every test passes with nothing taken out", async () => {
  const results = await full;
  assert.ok(results.size >= 79, `only ${results.size} tests ran`);
  assert.deepEqual([...results].filter(([, ok]) => !ok), []);
});

for (const [i, m] of MUTANTS.entries()) {
  it(`without ${m.without}, the tests for it fail`, async () => {
    const dir = path.join(scratch, String(i));
    mkdirSync(dir);
    for (const one of [{ file: m.file, swap: m.swap }, ...(m.also ? [m.also] : [])]) {
      let code = readFileSync(path.join(gsc, `${one.file}.ts`), "utf8");
      for (const [find, replace] of one.swap) {
        assert.equal(code.split(find).length, 2, `this has to be in ${one.file}.ts exactly once, so update it here: ${find}`);
        code = code.replace(find, () => replace);
      }
      writeFileSync(path.join(dir, `${one.file}.ts`), code);
    }
    const names = await full;
    const results = await run(dir);
    for (const name of m.fails) {
      assert.ok(names.has(name), `there's no test called ${name}`);
      // A test that never finished, because what it waits for never came, also counts as failed.
      assert.notEqual(results.get(name), true, `passes without ${m.without}: ${name}`);
    }
    assert.ok([...results.values()].some((ok) => ok), "the changed code still ran");
  });
}

it("every race is shown to fail without its protection", async () => {
  const shown = new Set(MUTANTS.flatMap((m) => m.fails));
  const races = [...(await full).keys()].filter((n) => /^(a disconnect|an account switch) (during|while|waits|after) /.test(n));
  assert.equal(races.length, 26);
  assert.deepEqual(races.filter((n) => !shown.has(n)), []);
});
