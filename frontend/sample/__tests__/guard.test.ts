/** Demo mode really is offline: this tries every way out. None may work. The addresses are ones reserved for documentation. */
import assert from "node:assert/strict";
import childProcess, { fork, spawn } from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { test } from "node:test";
import { allowPort, isThisComputer, refuse, startGuard } from "../guard";

const folder = process.env.SEOFY_DATA_DIR!, realFetch = globalThis.fetch;
const portOf = (s: net.Server | http.Server) => (s.address() as net.AddressInfo).port;
const pipe = process.platform === "win32" ? "\\\\.\\pipe\\ranknest-guard-test" : path.join(folder, "other-program.sock");
/** Opened before the guard is on, as another program's would be. */
const other = http.createServer((_q, r) => r.end("someone else's"));
other.listen(0, "127.0.0.1");
await once(other, "listening");
const theirs = portOf(other);
delete process.env.PORT;
startGuard(folder);

async function blocked(name: string, go: () => Promise<unknown>) {
  const started = Date.now();
  await assert.rejects(go, (e: Error & { cause?: Error }) => /Demo mode is offline/.test(`${e.message} ${e.cause?.message ?? ""}`), name);
  assert.ok(Date.now() - started < 1500, `${name} was refused at once`);
}
const viaEvent = (make: () => NodeJS.EventEmitter) => async () => { const [e] = await once(make(), "error"); throw e; };

test("nothing connects to another computer", async () => {
  const lookup = ((_h: string, _o: unknown, cb: (e: null, a: string, f: number) => void) => cb(null, "198.18.0.10", 4)) as never;
  const ways: Record<string, () => Promise<unknown>> = {
    "fetch to a name": () => realFetch("https://service.example/"),
    "fetch to an address": () => realFetch("http://203.0.113.10/"),
    "fetch to the address every name gets": () => realFetch("http://198.18.0.10/"),
    "http.get": viaEvent(() => http.get("http://service.example/")),
    "https.get": viaEvent(() => https.get("https://service.example/")),
    "https.get with its own lookup": viaEvent(() => https.get("https://service.example/", { lookup })),
    "tls.connect": viaEvent(() => tls.connect(443, "service.example")),
    "net.connect(port, host)": viaEvent(() => net.connect(80, "203.0.113.10")),
    "net.connect to the address every name gets": viaEvent(() => net.connect(443, "198.18.0.10")),
    "net.connect({ host })": viaEvent(() => net.connect({ port: 80, host: "198.51.100.7" })),
    "new Socket().connect": viaEvent(() => new net.Socket().connect(25, "mail.example")),
    "IPv6": viaEvent(() => net.connect(80, "2001:db8::1")),
    "UDP": async () => dgram.createSocket("udp4").send("x", 53, "203.0.113.53"),
    "a separate name resolver": async () => new dns.Resolver(),
  };
  for (const [name, go] of Object.entries(ways)) await blocked(name, go);
});

test("nothing connects to another program on this computer", async () => {
  await blocked("its port", viaEvent(() => net.connect(theirs, "127.0.0.1")));
  await blocked("its port, by name", viaEvent(() => net.connect(theirs, "localhost")));
  await blocked("fetch to its port", () => realFetch(`http://127.0.0.1:${theirs}/`));
  await blocked("its socket file", viaEvent(() => net.connect(pipe)));
  await blocked("its socket file, as options", viaEvent(() => net.connect({ path: pipe })));
  assert.match(refuse("127.0.0.1", 5432)!, /port 5432 on this computer/);
  allowPort(theirs); // the one way in: the PDF printer that started the server
  assert.equal(await (await realFetch(`http://127.0.0.1:${theirs}/`)).text(), "someone else's");
  other.close();
});

test("no program can be started", async () => {
  for (const tool of ["claude", "codex", "/usr/local/bin/claude", "curl", "python3", "open", "cmd.exe", "bash", "node", process.execPath]) await blocked(`starting ${tool}`, async () => spawn(tool, ["--version"]));
  await blocked("a forked program", async () => fork("x.js"));
  await blocked("a shell through node", async () => spawn("node", ["-v"], { shell: true }));
  await blocked("exec", async () => childProcess.exec("node -v"));
  await blocked("execSync", async () => childProcess.execSync("node -v"));
});

test("names are answered here, never with a real or a private address", async () => {
  assert.equal((await dns.promises.lookup("service.example")).address, "198.18.0.10");
  assert.deepEqual(await dns.promises.resolve4("service.example"), ["198.18.0.10"]);
  await assert.rejects(dns.promises.resolveTxt("service.example"));
  for (const h of ["127.0.0.1.example.com", "localhost.example.com", "127.example", "0x7f.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::", "::ffff:203.0.113.8"]) assert.equal(isThisComputer(h), false, h);
});

test("this server's own port still works, until it's closed", async () => {
  const server = http.createServer((_q, r) => r.end("ok")).listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = portOf(server);
  assert.equal(await (await realFetch(`http://127.0.0.1:${port}/`)).text(), "ok");
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  assert.ok(refuse("127.0.0.1", port));
  process.env.PORT = "7172"; // Next was already listening when the guard went on
  assert.equal(refuse("localhost", 7172), null);
  assert.ok(refuse("service.example", 7172));
});

test("whatever it's asked for, a server only listens for this computer", async () => {
  for (const [name, start] of Object.entries<(s: net.Server, done: () => void) => void>({
    "no address": (s, done) => s.listen(0, done), "nothing at all": (s, done) => s.listen(done), "every address": (s, done) => s.listen(0, "0.0.0.0", done), "every IPv6 address": (s, done) => s.listen(0, "::", done),
    "a waiting list but no address": (s, done) => s.listen(0, 10, done), "options with no address": (s, done) => s.listen({ port: 0 }, done), "options with every address": (s, done) => s.listen({ port: 0, host: "0.0.0.0" }, done), "a port as text": (s, done) => s.listen("0", done),
  })) {
    const s = net.createServer();
    await new Promise<void>((done) => start(s, done));
    assert.equal((s.address() as net.AddressInfo).address, "127.0.0.1", name);
    s.close();
  }
});

test("what was blocked is written to the log, once each", () => {
  const log = fs.readFileSync(path.join(folder, "sample-blocked.log"), "utf8");
  assert.equal(log.match(/connection to 203\.0\.113\.10:80\n/g)?.length, 1);
  assert.match(log, /program curl/);
  assert.match(log, /shell command node/);
});
