// Restoring a backup, on a REAL database (the scratch PGlite this suite's run.mjs points at): the saved
// Search Console site list stays only if it's this computer's sign-in's (lib/gsc/store
// keepSitesOfThisSignIn, which lib/backup/dbImport runs on the database it builds). The same SQL a
// restore runs, on Postgres itself. lib/gsc/__tests__/sites/account.test.ts has the races and the
// offline picker.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pg } from "@/lib/db/pg";
import { keepSitesOfThisSignIn, readSignInSites, readSites, saveSites, signInId, writeTokens } from "@/lib/gsc/store";

const account = (name: string) => ({ access_token: `token-${name}`, refresh_token: `refresh-${name}`, expiry: Date.now() + 3_600_000, email: `${name}@example.com` });
const list = (...sites: string[]) => sites.map((siteUrl) => ({ siteUrl, permissionLevel: "siteOwner" }));
const names = async () => (await readSites()).map((s) => s.siteUrl);

describe("a restored backup's saved site list, on the real database", () => {
  it("is emptied when it's another account's or no one's, and kept when it's this computer's", async () => {
    const db = await pg();
    assert.ok(db, "the scratch database started");
    const thisComputer = account("a");
    await writeTokens(thisComputer);

    // Another account's backup: its list, kept with its own sign-in.
    await saveSites(list("sc-domain:b.example"), signInId(account("b")));
    assert.equal(await keepSitesOfThisSignIn(db), false);
    assert.deepEqual(await readSignInSites(signInId(thisComputer)), [], "never this account's");
    assert.deepEqual(await names(), [], "and its names are gone");

    // A backup from before this version: its list has no sign-in, so it could be anyone's.
    await saveSites(list("sc-domain:b.example"), "x");
    await db.query("DELETE FROM gsc_store WHERE key=$1", ["sites-sign-in.json"]);
    assert.deepEqual(await names(), ["sc-domain:b.example"]);
    assert.equal(await keepSitesOfThisSignIn(db), false);
    assert.deepEqual(await readSignInSites(signInId(thisComputer)), []);
    assert.deepEqual(await names(), []);

    // This computer's own backup keeps its list.
    await saveSites(list("sc-domain:a.example"), signInId(thisComputer));
    assert.equal(await keepSitesOfThisSignIn(db), true);
    assert.deepEqual((await readSignInSites(signInId(thisComputer))).map((s) => s.siteUrl), ["sc-domain:a.example"]);

    // With no sign-in on this computer, a restored list is no one's.
    await db.query("DELETE FROM gsc_store WHERE key=$1", ["tokens.json"]);
    assert.equal(await keepSitesOfThisSignIn(db), false);
    assert.deepEqual(await names(), []);
  });
});
