// What the running app may ask of the launcher, over http on 127.0.0.1 (frontend/lib/launcher.ts, lib/pdf/print.ts).
//
// Every address wants the secret made for this start, which only the server knows. A web page can't use it either: it
// can't know the secret, and any request a browser marks as its own is refused before that's looked at.
import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import { PrintError, readJob, STATUS_FOR } from "./print.mjs";
import { newToken } from "./settings.mjs";

const BODY_MAX = 64 * 1024;

const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

function send(res, status, body) {
  if (res.headersSent || res.destroyed) return;
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > BODY_MAX) reject(Object.assign(new Error("too large"), { status: 413, code: "too_large" }));
      else chunks.push(chunk);
    });
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(Object.assign(new Error("bad json"), { status: 400, code: "bad_json" })); }
    });
    req.on("error", reject);
  });
}

/**
 * @param {object} opts
 * @param {string} opts.id         this launcher, for a second one that finds it running
 * @param {object} [opts.printer]  createPrinter (print.mjs), when this computer has a browser to print with
 * @param {Record<string, (body: any) => unknown>} opts.actions  "GET /status", "POST /restore", … to what they answer.
 *   One that throws answers 409 with its message, which the page shows.
 */
export async function startControl({ id, printer, actions }) {
  const token = newToken();
  const server = http.createServer(async (req, res) => {
    const at = (req.url || "").split("?")[0];
    // A page on another site can point its own name at 127.0.0.1, but then the Host header still says that name.
    if (req.headers.host !== `127.0.0.1:${server.address()?.port}`) return send(res, 403, { error: "bad_host" });
    if (req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined) return send(res, 403, { error: "forbidden" });
    if (req.method === "GET" && at === "/alive") return send(res, 200, { id });
    const [, given] = /^Bearer (\S+)$/.exec(String(req.headers.authorization || "")) ?? [];
    if (!given || !same(given, token)) return send(res, 401, { error: "unauthorized" });
    const print = at === "/print" && !!printer;
    const action = actions[`${req.method} ${at}`];
    if (!action && !print) return send(res, 404, { error: "not_found" });
    try {
      let body;
      if (req.method === "POST") {
        if (String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase() !== "application/json") return send(res, 415, { error: "json_only" });
        body = await readBody(req);
      }
      if (!print) return send(res, 200, await action(body));
      if (req.method !== "POST") return send(res, 405, { error: "method_not_allowed" });
      const job = readJob(body);
      if (job.error) return send(res, job.status, { error: job.error, message: job.message });
      // A caller that gave up frees its place in the queue.
      send(res, 200, await printer.print(job, (cancel) => res.on("close", () => { if (!res.writableFinished) cancel(); })));
    } catch (err) {
      if (err instanceof PrintError) send(res, STATUS_FOR[err.code], { error: err.code, message: err.message });
      else send(res, err.status ?? 409, { error: err.code ?? "failed", message: err.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

/** Whether the launcher that wrote `running.json` still answers there. */
export async function stillRunning(note) {
  if (!note || typeof note.control !== "string" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(note.control)) return false;
  try {
    const res = await fetch(`${note.control}/alive`, { signal: AbortSignal.timeout(2000) });
    return res.ok && (await res.json()).id === note.id;
  } catch {
    return false;
  }
}
