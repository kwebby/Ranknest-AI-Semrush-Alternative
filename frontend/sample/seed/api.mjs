// How the filler talks to a running demo: only through the app's own addresses, as its pages do.
import { MAIN } from "./content.mjs";

export const q = encodeURIComponent;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A date in the user's own time zone, `days` from today: "2026-11-30". */
export function localDay(days = 0) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** A moment on a day that many days ago. */
export const dayAt = (daysAgo, time = "09:20") => new Date(`${localDay(-daysAgo)}T${time}:00`).toISOString();

/** An answer that isn't a success. */
export class ApiError extends Error {
  constructor(what, status, body) {
    const why = typeof body === "object" && body ? [body.error, body.message].filter(Boolean).join(": ") : String(body).replace(/\s+/g, " ").slice(0, 120);
    super(`${what} answered ${status}${why ? ` (${why})` : ""}`);
    this.status = status;
    this.body = body;
  }
}

export function connect(base) {
  /**
   * One request. `property` is the site picked in the header. `ago` asks the made-up services for their answers from that
   * many days ago (sample/asof.ts), so a result dated then says what it would have said.
   */
  async function call(method, url, { body, form, property = MAIN, ago = 0 } = {}) {
    const headers = { cookie: `rn_property=${q(property)}` };
    if (form === undefined) headers["content-type"] = "application/json";
    if (ago) headers["x-sample-days-ago"] = String(ago);
    const res = await fetch(base + url, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)), redirect: "error" });
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* a web page, or nothing */ }
    if (!res.ok || typeof data !== "object" || data === null) throw new ApiError(`${method} ${url.split("?")[0]}`, res.status, data);
    return data;
  }
  const get = (url, opts) => call("GET", url, opts), post = (url, body, opts) => call("POST", url, { ...opts, body }), put = (url, body, opts) => call("PUT", url, { ...opts, body });

  /** Waits for work the app has started. `read` gives its state. */
  async function finish(read, minutes = 5) {
    for (const until = Date.now() + minutes * 60_000; ; await sleep(400)) {
      const job = await read();
      if (job.status === "done") return job;
      if (["error", "failed", "stopped", "cancelled", "interrupted"].includes(job.status)) throw new Error(job.error ?? job.note ?? `it ended as ${job.status}`);
      if (Date.now() > until) throw new Error(`it was still running after ${minutes} minutes`);
    }
  }
  /** Sends an order that costs money, once to see its price and once to say yes to it. The money is made up too. */
  async function buy(url, body, opts) {
    const { quote } = await post(url, body, opts);
    return post(url, { ...body, approved: quote.price }, opts);
  }
  /** Gives something its date (sample/backdate.ts). */
  const date = (kind, id, at) => post("/api/sample-history", { items: [{ kind, id, at }] });
  const history = async (tool) => (await get(`/api/history?tool=${tool}`)).items;
  /** The newest saved result of a tool. The filler runs one search of each kind at a time, so it's the one just made. */
  const newest = async (tool, words) => {
    const row = (await history(tool)).find((r) => !words || [r.query, r.title].some((x) => String(x ?? "").toLowerCase().includes(words.toLowerCase())));
    if (!row) throw new Error("its saved result wasn't found");
    return row.id;
  };
  return { base, call, get, post, put, finish, buy, date, history, newest };
}
