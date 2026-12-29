import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { __setDriveTestDeps, driveDestination, driveStatus } from "@/lib/backup/destinations/drive";
import type { BackupManifest } from "@/lib/backup/types";
import { exchangeCode } from "@/lib/gsc/google";
import { readTokens, writeTokens } from "@/lib/gsc/store";
import { DRIVE_SCOPE } from "../drive";
import { SAMPLE_KEY } from "../world";

const data = process.env.SEOFY_DATA_DIR!, signal = new AbortController().signal, quiet = () => undefined;
const manifest = (id: string) => ({ id, createdAt: new Date().toISOString(), appVersion: "0.0.0", trigger: "manual", settings: { included: false } }) as unknown as BackupManifest;
const md5 = (b: Buffer) => createHash("md5").update(b).digest("hex");

test("the normal sign-in has no Drive, and Connect Google Drive adds it", async () => {
  const plain = await exchangeCode(`${SAMPLE_KEY}-google-code`), withDrive = await exchangeCode(`${SAMPLE_KEY}-google-code-drive`);
  assert.ok(!plain.scope!.includes(DRIVE_SCOPE) && withDrive.scope!.split(" ").includes(DRIVE_SCOPE));
  for (const code of [`${SAMPLE_KEY}-google-code-drive2`, `${SAMPLE_KEY}`, "4/a-real-looking-code", ""]) await assert.rejects(exchangeCode(code), /400/, code);
  // Renewing a sign-in keeps what it could do, and never adds Drive.
  const renew = async (token: string) => ((await (await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token }) })).json()) as { scope: string }).scope;
  assert.ok((await renew(withDrive.refresh_token!)).includes(DRIVE_SCOPE));
  assert.ok(!(await renew(plain.refresh_token!)).includes(DRIVE_SCOPE));

  assert.equal((await driveStatus({ fresh: true })).state, "needs_scope");
  const about = (token: string) => fetch("https://www.googleapis.com/drive/v3/about", { headers: { Authorization: `Bearer ${token}` } });
  assert.equal((await about(plain.access_token)).status, 403);
  assert.equal((await about("some-other-token")).status, 401);
});

test("a backup goes to Drive in parts and comes back the same, with the app's own checks", async () => {
  const before = (await readTokens())!;
  await writeTokens(await exchangeCode(`${SAMPLE_KEY}-google-code-drive`));
  __setDriveTestDeps({ chunkBytes: 256 * 1024, retryBaseMs: 1 });
  try {
    const status = await driveStatus({ fresh: true });
    assert.ok(status.state === "ready" && status.account?.email === "sam@example.com");
    // Random bytes, so anything that treats them as text would damage them. Three full parts and a short one.
    const bytes = randomBytes(3 * 256 * 1024 + 4321), archive = path.join(data, "backup.bin"), back = path.join(data, "back.bin");
    fs.writeFileSync(archive, bytes);
    const steps: number[] = [];
    const { ref } = await driveDestination.upload(archive, manifest("11111111-1111-4111-8111-111111111111"), (done: number) => steps.push(done), signal);
    assert.ok(steps.length >= 5, "it went in parts");
    const [record, ...others] = await driveDestination.list();
    assert.ok(record.ref === ref && record.sizeBytes === bytes.length && !others.length);
    await driveDestination.download(ref, back, quiet, signal);
    assert.equal(md5(fs.readFileSync(back)), md5(bytes));
    assert.equal((JSON.parse(fs.readFileSync(path.join(data, "sample-drive/files.json"), "utf8")) as { id: string; md5Checksum?: string }[]).find((f) => f.id === ref)?.md5Checksum, md5(bytes));

    // A download that stopped halfway carries on from where it was.
    const auth = { Authorization: `Bearer ${SAMPLE_KEY}-google-access-drive` };
    const rest = await fetch(`https://www.googleapis.com/drive/v3/files/${ref}?alt=media`, { headers: { ...auth, Range: "bytes=1000-" } });
    assert.equal(rest.status, 206);
    assert.equal(md5(Buffer.from(await rest.arrayBuffer())), md5(bytes.subarray(1000)));
    // A stored file that's damaged is refused by the app's own MD5 check.
    const stored = path.join(data, "sample-drive", ref), good = fs.readFileSync(stored), bad = Buffer.from(good);
    bad[5000] ^= 255;
    fs.writeFileSync(stored, bad);
    await assert.rejects(driveDestination.download(ref, `${back}2`, quiet, signal), /damaged/);
    fs.writeFileSync(stored, good);

    // Asking where an upload is up to, sending a part twice, a part that's the wrong size, and cancelling.
    const start = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable", { method: "POST", headers: { ...auth, "X-Upload-Content-Length": String(600_000) }, body: JSON.stringify({ name: "part" }) });
    const session = start.headers.get("location")!, put = (range: string, body?: Uint8Array) => fetch(session, { method: "PUT", headers: { ...auth, "Content-Range": range }, body: body as BodyInit | undefined });
    const first = await put("bytes 0-262143/600000", randomBytes(262144));
    assert.deepEqual([first.status, first.headers.get("range")], [308, "bytes=0-262143"]);
    assert.equal((await put("bytes */600000")).headers.get("range"), "bytes=0-262143");
    assert.equal((await put("bytes 0-262143/600000", randomBytes(262144))).headers.get("range"), "bytes=0-262143");
    assert.equal((await put("bytes 262144-262243/600000", randomBytes(100))).status, 400);
    assert.equal((await fetch(session, { method: "DELETE" })).status, 204);
    assert.equal((await put("bytes */600000")).status, 404);
    assert.equal((await fetch(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent("name contains 'x'")}`, { headers: auth })).status, 400);

    await driveDestination.remove(ref);
    assert.deepEqual(await driveDestination.list(), []);
  } finally {
    __setDriveTestDeps(null);
    await writeTokens(before);
  }
});
