import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";

/** A temporary folder, deleted when the tests of this file are over. */
export function scratch() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "ranknest-launcher-")));
  after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

export async function until(test, ms = 5000, what = "it") {
  for (const by = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 20))) {
    if (await test()) return;
    if (Date.now() > by) throw new Error(`waited ${ms} ms, but ${what} didn't happen`);
  }
}

export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });

/** One request with exactly these headers, which fetch wouldn't allow. */
export function ask(url, { method = "GET", headers = {}, body, onRequest } = {}) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (part) => { text += part; });
      res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: json, text, ms: Date.now() - started }); });
    });
    req.on("error", reject);
    req.end(body);
    onRequest?.(req);
  });
}
