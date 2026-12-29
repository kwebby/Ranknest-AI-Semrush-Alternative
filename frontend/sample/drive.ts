/**
 * The made-up Google Drive, for backups. Files are kept in sample-drive in the demo's data folder, which
 * backups don't include. It does what lib/backup/destinations/drive uses: folders, lists, uploads in parts
 * that can be resumed, downloads that can be resumed, and an MD5 worked out from the bytes it really stored.
 * Only the sign-in from "Connect Google Drive" may use it.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { googleError, json } from "./reply";
import type { SampleRequest } from "./types";
import { MEMBER, SAMPLE_KEY } from "./world";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Drive refuses a part that isn't a multiple of this, unless it's the last one. */
const QUANTUM = 256 * 1024;
const LIMIT = 15 * 1024 ** 3, OTHER_FILES = 2.4 * 1024 ** 3;

interface DriveFile { id: string; name: string; mimeType: string; parents: string[]; appProperties: Record<string, string>; description?: string; createdTime: string; trashed: boolean; size?: string; md5Checksum?: string }
interface Upload { file: DriveFile; total: number; got: number }

const folder = () => path.join(process.env.SEOFY_DATA_DIR || ".", "sample-drive");
const blob = (id: string) => path.join(folder(), id);
/** Uploads that haven't finished. One that's lost in a restart has expired, as it might have in Drive. */
const uploads = new Map<string, Upload>();

function read(): DriveFile[] {
  try { return JSON.parse(fs.readFileSync(path.join(folder(), "files.json"), "utf8")) as DriveFile[]; } catch { return []; }
}
function write(files: DriveFile[]) {
  fs.mkdirSync(folder(), { recursive: true });
  const file = path.join(folder(), "files.json");
  fs.writeFileSync(`${file}.new`, JSON.stringify(files, null, 2));
  fs.renameSync(`${file}.new`, file);
}
let made = 0;
const newId = () => `SAMPLE_drive_${Date.now().toString(36)}_${(made += 1)}`;

function toFile(meta: Partial<DriveFile>): DriveFile {
  return {
    id: newId(), name: String(meta.name ?? "Untitled"), mimeType: String(meta.mimeType ?? "application/octet-stream"), parents: Array.isArray(meta.parents) ? meta.parents.map(String) : ["root"],
    appProperties: { ...meta.appProperties }, ...(meta.description ? { description: String(meta.description) } : {}), createdTime: new Date().toISOString(), trashed: false,
  };
}

/** A files.list search. Every condition is checked, and one this doesn't know is an error rather than ignored. */
function matching(files: DriveFile[], q: string): DriveFile[] | null {
  const conditions: ((f: DriveFile) => boolean)[] = [];
  const known: [RegExp, (m: RegExpExecArray) => (f: DriveFile) => boolean][] = [
    [/^appProperties has \{ key='([^']*)' and value='([^']*)' \}/, (m) => (f) => f.appProperties[m[1]] === m[2]],
    [/^mimeType = '([^']*)'/, (m) => (f) => f.mimeType === m[1]],
    [/^'([^']*)' in parents/, (m) => (f) => f.parents.includes(m[1])],
    [/^trashed = (true|false)/, (m) => (f) => f.trashed === (m[1] === "true")],
  ];
  for (let rest = q.trim(); rest; ) {
    let found: RegExpExecArray | null = null;
    for (const [re, make] of known) if ((found = re.exec(rest))) { conditions.push(make(found)); break; }
    if (!found) return null;
    rest = rest.slice(found[0].length).trim().replace(/^and\s+/, "");
  }
  return files.filter((f) => conditions.every((ok) => ok(f)));
}

/** Sends a stored file, or the end of it when a download is being resumed. */
function download(file: DriveFile, range: string | null): Response {
  const size = Number(file.size ?? 0), from = Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0);
  if (range && from >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  const bytes = fs.readFileSync(blob(file.id)).subarray(from);
  return new Response(new Uint8Array(bytes), {
    status: range ? 206 : 200,
    headers: { "content-type": file.mimeType, "content-length": String(bytes.length), ...(range ? { "content-range": `bytes ${from}-${size - 1}/${size}` } : {}) },
  });
}

async function upload(req: SampleRequest): Promise<Response | undefined> {
  const id = req.url.searchParams.get("upload_id");
  if (!id) {
    if (req.method !== "POST" || req.url.searchParams.get("uploadType") !== "resumable") return undefined;
    const meta = await req.json<Partial<DriveFile>>(), file = toFile(meta), total = Number(req.headers.get("x-upload-content-length"));
    if (!Number.isInteger(total) || total <= 0) return googleError(400, "X-Upload-Content-Length must be the size of the file.");
    if (!file.parents.every((p) => p === "root" || read().some((f) => f.id === p && !f.trashed))) return googleError(404, `File not found: ${file.parents.join()}.`);
    if (OTHER_FILES + total > LIMIT) return googleError(403, "The user's Drive storage quota has been exceeded.", "storageQuotaExceeded");
    fs.mkdirSync(folder(), { recursive: true });
    fs.writeFileSync(`${blob(file.id)}.part`, "");
    uploads.set(file.id, { file, total, got: 0 });
    return new Response(null, { status: 200, headers: { location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${file.id}` } });
  }

  const u = uploads.get(id);
  if (!u) return googleError(404, "The upload session has expired.");
  const part = `${blob(id)}.part`;
  if (req.method === "DELETE") {
    uploads.delete(id);
    fs.rmSync(part, { force: true });
    return new Response(null, { status: 204 });
  }
  if (req.method !== "PUT") return undefined;
  const more = () => new Response(null, { status: 308, headers: u.got ? { range: `bytes=0-${u.got - 1}` } : {} });
  const range = req.headers.get("content-range") ?? "", sent = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
  if (!sent) return /^bytes \*\/\d+$/.test(range) ? more() : googleError(400, "Content-Range is missing or not valid.");
  const [from, to, total] = sent.slice(1).map(Number), bytes = await req.bytes();
  if (total !== u.total || bytes.length !== to - from + 1 || to >= total) return googleError(400, "Content-Range doesn't match what was sent.");
  // Drive keeps only what follows on from what it already has, and says where it's up to.
  if (from !== u.got) return more();
  const last = to === total - 1;
  if (!last && bytes.length % QUANTUM) return googleError(400, "Each part except the last must be a multiple of 256 KiB.");
  fs.appendFileSync(part, bytes);
  u.got += bytes.length;
  if (!last) return more();

  uploads.delete(id);
  fs.renameSync(part, blob(id));
  // From the bytes on disk, so a damaged copy is noticed.
  const stored = fs.readFileSync(blob(id)), file: DriveFile = { ...u.file, size: String(stored.length), md5Checksum: createHash("md5").update(stored).digest("hex") };
  write([...read(), file]);
  return json(file);
}

export async function drive(req: SampleRequest): Promise<Response | undefined> {
  const auth = req.headers.get("authorization");
  // Cancelling an upload sends no sign-in: its address is the proof, as in Drive.
  const cancelling = req.method === "DELETE" && req.url.searchParams.has("upload_id");
  if (!cancelling && auth === `Bearer ${SAMPLE_KEY}-google-access`) return googleError(403, "Request had insufficient authentication scopes.", "insufficientPermissions");
  if (!cancelling && auth !== `Bearer ${SAMPLE_KEY}-google-access-drive`) return googleError(401, "Request had invalid authentication credentials.");

  const p = req.url.pathname, q = req.url.searchParams;
  if (p === "/upload/drive/v3/files") return upload(req);
  if (p === "/drive/v3/about" && req.method === "GET") {
    const used = read().reduce((n, f) => n + Number(f.size ?? 0), 0);
    return json({ storageQuota: { limit: String(LIMIT), usage: String(OTHER_FILES + used), usageInDrive: String(Math.round(OTHER_FILES * 0.4) + used), usageInDriveTrash: "0" }, user: { displayName: MEMBER.name, emailAddress: MEMBER.email } });
  }
  if (p === "/drive/v3/files" && req.method === "POST") {
    const file = toFile(await req.json<Partial<DriveFile>>());
    write([...read(), file]);
    return json(file);
  }
  if (p === "/drive/v3/files" && req.method === "GET") {
    const found = matching(read(), q.get("q") ?? "");
    if (!found) return googleError(400, `Invalid Value: ${q.get("q")}`);
    const newestFirst = /\bdesc\b/.test(q.get("orderBy") ?? "");
    found.sort((a, b) => (a.createdTime < b.createdTime ? -1 : a.createdTime > b.createdTime ? 1 : 0) * (newestFirst ? -1 : 1));
    const size = Math.min(1000, Math.max(1, Number(q.get("pageSize")) || 100)), start = Number(/^SAMPLE-page-(\d+)$/.exec(q.get("pageToken") ?? "")?.[1] ?? 0);
    return json({ files: found.slice(start, start + size), ...(start + size < found.length ? { nextPageToken: `SAMPLE-page-${start + size}` } : {}) });
  }
  const id = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(p)?.[1];
  if (!id) return undefined;
  const files = read(), file = files.find((f) => f.id === id);
  if (!file) return googleError(404, `File not found: ${id}.`);
  if (req.method === "DELETE") {
    write(files.filter((f) => f.id !== id && !f.parents.includes(id)));
    for (const gone of files) if (gone.id === id || gone.parents.includes(id)) fs.rmSync(blob(gone.id), { force: true });
    return new Response(null, { status: 204 });
  }
  if (req.method !== "GET") return undefined;
  return q.get("alt") === "media" ? download(file, req.headers.get("range")) : json(file);
}
