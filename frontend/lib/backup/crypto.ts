/**
 * Passphrase encryption for settings files (`.rnsettings`, and the settings folded into a
 * `.rnbackup`): scrypt stretches the passphrase into a key, AES-256-GCM encrypts and
 * authenticates. A wrong passphrase and a file changed after it was saved fail the same way,
 * at GCM's tag check — which OpenSSL does in constant time — before a single decrypted byte
 * is used. Nothing here compares secrets itself.
 *
 * Why these numbers: N=2^17, r=8 costs ~128 MiB and a few hundred milliseconds per attempt.
 * The user pays that once per import; someone guessing offline pays it for every guess.
 * Node's default scrypt `maxmem` (32 MiB) refuses N=2^17 outright, hence the explicit 256 MiB.
 *
 * Reading is defensive because the parameters come from the file: an absurd N or r would make
 * a crafted file allocate gigabytes, so anything outside a sane window is "corrupt" before
 * scrypt runs.
 *
 * The passphrase is NFC-normalised first: the same characters typed on macOS and on Windows
 * can arrive in different Unicode forms, and a file has to open on the machine it moves to.
 *
 * Server-only. Nothing here logs, and no error message carries the passphrase or plaintext.
 */

import { createCipheriv, createDecipheriv, randomBytes, scrypt, scryptSync, type ScryptOptions } from "node:crypto";
import { BackupError } from "./jobs";
import type { SettingsEnvelope } from "./types";

export type KdfInfo = NonNullable<SettingsEnvelope["kdf"]>;
export type CipherInfo = NonNullable<SettingsEnvelope["cipher"]>;

/** What a sealed payload needs to be opened again, besides the passphrase. */
export interface Sealed {
  kdf: KdfInfo;
  cipher: CipherInfo;
  /** base64 ciphertext. */
  data: string;
}

export const KDF_PARAMS = { N: 2 ** 17, r: 8, p: 1 } as const;
export const SCRYPT_MAXMEM = 256 * 1024 * 1024;
/** Server-side floor. The renderer's meter (components/settings/ui.tsx) asks for more. */
export const PASSPHRASE_MIN_LENGTH = 10;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Characters, not UTF-16 units, so an emoji counts once. */
export function passphraseLength(passphrase: string): number {
  return Array.from(passphrase.normalize("NFC")).length;
}

/** For a passphrase that is about to protect a new file. */
export function checkNewPassphrase(passphrase: string): void {
  if (passphraseLength(passphrase) < PASSPHRASE_MIN_LENGTH) {
    throw new BackupError(
      "passphrase_required",
      `Use a passphrase of at least ${PASSPHRASE_MIN_LENGTH} characters — it is the only thing protecting this file.`,
    );
  }
}

function scryptOptions(kdf: Pick<KdfInfo, "N" | "r" | "p">): ScryptOptions {
  return { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: SCRYPT_MAXMEM };
}

function secret(passphrase: string): Buffer {
  return Buffer.from(passphrase.normalize("NFC"), "utf8");
}

function deriveKey(passphrase: string, salt: Buffer, kdf: Pick<KdfInfo, "N" | "r" | "p">): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(secret(passphrase), salt, KEY_BYTES, scryptOptions(kdf), (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function corrupt(): BackupError {
  return new BackupError("corrupt", "This settings file is damaged: its encryption details are not readable.");
}

function isBase64(s: unknown): s is string {
  return typeof s === "string" && s.length % 4 === 0 && BASE64.test(s);
}

/**
 * Validate the parameters a file carries and decode them. Throws BackupError("corrupt") for
 * anything this build would not have written or cannot safely run.
 */
export function checkSealed(sealed: Sealed): { salt: Buffer; iv: Buffer; tag: Buffer; data: Buffer } {
  const { kdf, cipher } = sealed ?? ({} as Sealed);
  if (!kdf || kdf.name !== "scrypt" || !cipher || cipher.name !== "aes-256-gcm") throw corrupt();
  const { N, r, p } = kdf;
  const pow2 = Number.isInteger(N) && N >= 2 ** 14 && N <= 2 ** 20 && (N & (N - 1)) === 0;
  if (!pow2 || !Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) throw corrupt();
  if (128 * N * r > SCRYPT_MAXMEM) throw corrupt();
  if (!isBase64(kdf.salt) || !isBase64(cipher.iv) || !isBase64(cipher.tag) || !isBase64(sealed.data)) throw corrupt();
  const salt = Buffer.from(kdf.salt, "base64");
  const iv = Buffer.from(cipher.iv, "base64");
  const tag = Buffer.from(cipher.tag, "base64");
  if (salt.length < SALT_BYTES || salt.length > 64 || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw corrupt();
  return { salt, iv, tag, data: Buffer.from(sealed.data, "base64") };
}

/**
 * Encrypt `plaintext` under `passphrase`. `aad` is authenticated but not encrypted: it binds
 * the ciphertext to the format it was written for, so it cannot be lifted into another one.
 */
export async function seal(plaintext: string | Buffer, passphrase: string, aad: string): Promise<Sealed> {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = await deriveKey(passphrase, salt, KDF_PARAMS);
  try {
    const c = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    c.setAAD(Buffer.from(aad, "utf8"));
    const data = Buffer.concat([c.update(typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext), c.final()]);
    return {
      kdf: { name: "scrypt", ...KDF_PARAMS, salt: salt.toString("base64") },
      cipher: { name: "aes-256-gcm", iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64") },
      data: data.toString("base64"),
    };
  } finally {
    key.fill(0);
  }
}

function decrypt(key: Buffer, parts: ReturnType<typeof checkSealed>, aad: string): Buffer {
  try {
    const d = createDecipheriv("aes-256-gcm", key, parts.iv, { authTagLength: TAG_BYTES });
    d.setAAD(Buffer.from(aad, "utf8"));
    d.setAuthTag(parts.tag);
    return Buffer.concat([d.update(parts.data), d.final()]);
  } catch {
    // GCM cannot tell a wrong key from altered bytes, so the message names both.
    throw new BackupError(
      "bad_passphrase",
      "That passphrase does not unlock this file. Check it and try again — if it is right, the file was changed after it was saved.",
    );
  } finally {
    key.fill(0);
  }
}

/** Decrypt without blocking the server's event loop (scrypt runs on the thread pool). */
export async function unseal(sealed: Sealed, passphrase: string, aad: string): Promise<Buffer> {
  const parts = checkSealed(sealed);
  const key = await deriveKey(passphrase, parts.salt, sealed.kdf);
  return decrypt(key, parts, aad);
}

/**
 * Synchronous twin for callers that cannot await (the restore staging contract). It holds the
 * event loop for the length of one scrypt, so prefer `unseal` wherever a Promise is fine.
 */
export function unsealSync(sealed: Sealed, passphrase: string, aad: string): Buffer {
  const parts = checkSealed(sealed);
  const key = scryptSync(secret(passphrase), parts.salt, KEY_BYTES, scryptOptions(sealed.kdf));
  return decrypt(key, parts, aad);
}
