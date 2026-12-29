/**
 * Where the ChatGPT plan's sign-in is kept at rest: an AES-256-GCM file.
 *
 *   <SEOFY_DATA_DIR>/ai-plans/chatgpt.enc   mode 0600 (folder 0700), written atomically
 *   key: env SEOFY_SECRETS_KEY — base64 of 32 random bytes that the launcher (scripts/start.mjs) creates
 *        once (`secrets.key`, 0600) and hands to the server. It never lives in the data folder,
 *        so the file alone (a backup, a synced folder) opens nothing.
 *
 * The bundle is NEVER written plain. Without a usable key (a dev server, a
 * missing or malformed SEOFY_SECRETS_KEY) or without a data folder, `store()` writes nothing (removing
 * an older file) and answers `{ stored: false }`; the token store then keeps the sign-in in memory
 * until the server stops and says so. A file that does not open (another key, tampered, not ours)
 * reads as "not signed in".
 *
 * The file is not in .env.local, not in a backup area (lib/backup FILE_AREAS), never logged, and no
 * route returns it. Writes are serialised in call order, so a sign-out that follows a refresh always
 * wins on disk. Server-only.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { PlanSecretStore } from "./tokenStore";

export const PLAN_SECRETS_DIR = "ai-plans";
export const CHATGPT_SECRET_FILE = "chatgpt.enc";

const ALG = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
/** Binds the ciphertext to its purpose: a file encrypted for anything else does not open here. */
const AAD = Buffer.from("ranknestai/ai-plans/chatgpt/v1", "utf8");
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The 32-byte key from SEOFY_SECRETS_KEY (base64), or null when absent or malformed. */
export function secretsKeyFrom(raw: string | undefined | null = process.env.SEOFY_SECRETS_KEY): Buffer | null {
  const text = (raw ?? "").trim();
  if (!text || !BASE64.test(text)) return null;
  const key = Buffer.from(text, "base64");
  return key.length === KEY_BYTES ? key : null;
}

/** <SEOFY_DATA_DIR>/ai-plans/chatgpt.enc, or null without a data folder (dev: memory only). */
export function chatgptSecretFile(dataDir: string | undefined | null = process.env.SEOFY_DATA_DIR): string | null {
  const dir = (dataDir ?? "").trim();
  return dir ? path.join(dir, PLAN_SECRETS_DIR, CHATGPT_SECRET_FILE) : null;
}

interface Envelope {
  v: 1;
  alg: typeof ALG;
  iv: string;
  tag: string;
  data: string;
}

export function sealSecret(plain: string, key: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALG, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(AAD);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const envelope: Envelope = {
    v: 1,
    alg: ALG,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
  return JSON.stringify(envelope);
}

/** The plaintext, or null for anything that is not ours or does not authenticate with this key. */
export function openSecret(text: string, key: Buffer): string | null {
  try {
    const e = JSON.parse(text) as Partial<Envelope>;
    if (e?.v !== 1 || e.alg !== ALG || typeof e.iv !== "string" || typeof e.tag !== "string" || typeof e.data !== "string")
      return null;
    const iv = Buffer.from(e.iv, "base64");
    const tag = Buffer.from(e.tag, "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
    const decipher = createDecipheriv(ALG, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(e.data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

async function removeFile(file: string | null): Promise<void> {
  if (!file) return;
  await fs.rm(file, { force: true });
}

async function writeAtomic(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, text, { mode: 0o600, flag: "wx" });
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  // rename keeps the tmp file's 0600; this only matters for a file that existed before (no-op on Windows).
  await fs.chmod(file, 0o600).catch(() => undefined);
}

/**
 * The encrypted file store. `file` and `key` are looked up at call time, so a test (or a data-folder
 * change) is seen without rebuilding the store.
 */
export function encryptedFileStore(
  o: { file?: () => string | null; key?: () => Buffer | null } = {},
): PlanSecretStore & { canEncrypt(): boolean } {
  const fileOf = o.file ?? (() => chatgptSecretFile());
  const keyOf = o.key ?? (() => secretsKeyFrom());
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    canEncrypt: () => !!fileOf() && !!keyOf(),
    get: () =>
      serial(async () => {
        const file = fileOf();
        const key = keyOf();
        if (!file || !key) return null;
        let text: string;
        try {
          text = await fs.readFile(file, "utf8");
        } catch {
          return null;
        }
        return openSecret(text, key);
      }),
    store: (value) =>
      serial(async () => {
        const file = fileOf();
        const key = keyOf();
        if (!value || !file || !key) {
          // Clearing, or no way to encrypt: never plain, and an older file must not outlive the change.
          await removeFile(file);
          return { stored: false };
        }
        await writeAtomic(file, sealSecret(value, key));
        return { stored: true };
      }),
  };
}
