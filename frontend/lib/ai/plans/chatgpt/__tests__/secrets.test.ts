// Where the ChatGPT sign-in is kept at rest: <data>/ai-plans/chatgpt.enc, AES-256-GCM with SEOFY_SECRETS_KEY, mode
// 0600, never plain. Without a key (or a data folder) nothing is written and an older file goes; a file
// that does not open with this key reads as "not signed in". A temp folder stands in for the data dir.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { chatgptSecretFile, encryptedFileStore, openSecret, sealSecret, secretsKeyFrom } from "../secrets";
import { TokenStore } from "../tokenStore";

const dir = mkdtempSync(path.join(tmpdir(), "ranknest-plan-secrets-"));

const BUNDLE = JSON.stringify({ v: 1, accessToken: `${Buffer.from('{"alg":"none"}').toString("base64url")}.e30.plan-pl4nB0ndle-access`, refreshToken: "rt-pl4nB0ndle" });

describe("the key and the file path", () => {
  it("takes a base64 32-byte key only, and needs a data folder", () => {
    const key = randomBytes(32);
    assert.deepEqual(secretsKeyFrom(key.toString("base64")), key);
    assert.equal(secretsKeyFrom(randomBytes(16).toString("base64")), null);
    assert.equal(secretsKeyFrom("not base64 !!"), null);
    assert.equal(secretsKeyFrom(""), null);
    assert.equal(secretsKeyFrom(undefined), null);
    assert.equal(chatgptSecretFile("/data"), path.join("/data", "ai-plans", "chatgpt.enc"));
    assert.equal(chatgptSecretFile(""), null);
  });

  it("seals with a fresh IV each time and opens only with the same key", () => {
    const key = randomBytes(32);
    const a = sealSecret(BUNDLE, key);
    const b = sealSecret(BUNDLE, key);
    assert.notEqual(a, b);
    assert.equal(openSecret(a, key), BUNDLE);
    assert.equal(openSecret(a, randomBytes(32)), null);
    const env = JSON.parse(a);
    env.data = Buffer.from("tampered").toString("base64");
    assert.equal(openSecret(JSON.stringify(env), key), null);
    assert.equal(openSecret("plain text", key), null);
  });
});

describe("the encrypted file store", () => {
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("writes the bundle encrypted, 0600 in a 0700 folder, and reads it back", async () => {
    const key = randomBytes(32);
    const file = path.join(dir, "one", "ai-plans", "chatgpt.enc");
    const store = encryptedFileStore({ file: () => file, key: () => key });
    assert.equal(store.canEncrypt(), true);
    assert.deepEqual(await store.store(BUNDLE), { stored: true });
    const text = readFileSync(file, "utf8");
    assert.ok(!text.includes("pl4nB0ndle"));
    assert.ok(!text.includes("eyJ"));
    if (process.platform !== "win32") {
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
    }
    assert.equal(await store.get(), BUNDLE);
    assert.deepEqual(await store.store(null), { stored: false });
    assert.equal(existsSync(file), false);
    assert.equal(await store.get(), null);
  });

  it("never writes plain: without a key nothing is written and an older file goes", async () => {
    const key = randomBytes(32);
    const file = path.join(dir, "two", "ai-plans", "chatgpt.enc");
    await encryptedFileStore({ file: () => file, key: () => key }).store(BUNDLE);
    assert.equal(existsSync(file), true);
    const keyless = encryptedFileStore({ file: () => file, key: () => null });
    assert.equal(keyless.canEncrypt(), false);
    assert.equal(await keyless.get(), null);
    assert.deepEqual(await keyless.store(BUNDLE), { stored: false });
    assert.equal(existsSync(file), false);
    const noDir = encryptedFileStore({ file: () => null, key: () => key });
    assert.deepEqual(await noDir.store(BUNDLE), { stored: false });
  });

  it("reads a file made with another key, or not ours, as signed out", async () => {
    const file = path.join(dir, "three", "chatgpt.enc");
    const writer = encryptedFileStore({ file: () => file, key: () => randomBytes(32) });
    await writer.store(BUNDLE);
    assert.equal(await encryptedFileStore({ file: () => file, key: () => randomBytes(32) }).get(), null);
    writeFileSync(file, BUNDLE);
    assert.equal(await encryptedFileStore({ file: () => file, key: () => randomBytes(32) }).get(), null);
  });

  it("serialises writes, so a sign-out right after a refresh wins on disk", async () => {
    const key = randomBytes(32);
    const file = path.join(dir, "four", "chatgpt.enc");
    const store = encryptedFileStore({ file: () => file, key: () => key });
    await Promise.all([store.store(BUNDLE), store.store(null)]);
    assert.equal(existsSync(file), false);
  });

  it("backs the token store: memory-only without a key, persisted with one", async () => {
    const key = randomBytes(32);
    const file = path.join(dir, "five", "chatgpt.enc");
    const reply = { accessToken: "at-x", refreshToken: "rt-x", idToken: null, expiresIn: 3600 };
    const fetch = async (): Promise<Response> => new Response("{}", { status: 500 });
    const noKey = new TokenStore({ secrets: encryptedFileStore({ file: () => file, key: () => null }), fetch, now: Date.now });
    await noKey.replace(reply);
    assert.equal(noKey.memoryOnly, true);
    assert.equal(existsSync(file), false);
    const withKey = new TokenStore({ secrets: encryptedFileStore({ file: () => file, key: () => key }), fetch, now: Date.now });
    await withKey.replace(reply);
    assert.equal(withKey.memoryOnly, false);
    const again = new TokenStore({ secrets: encryptedFileStore({ file: () => file, key: () => key }), fetch, now: Date.now });
    assert.equal((await again.get())?.accessToken, "at-x");
  });
});
