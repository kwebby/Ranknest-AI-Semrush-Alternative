// Prints report documents to PDF for the server (frontend/lib/pdf/print.ts), which has no browser of its own.
//
//   POST /print  { docId, token, pageSize: "A4" | "Letter", landscape?, footerHtml?, headerHtml? }
//             → { pdfBase64, coverPngBase64, pages }
//
// It loads only http://127.0.0.1:<app port>/api/reports/render/<docId>?t=<token>. The caller names a document, never an
// address, and both ids are checked against fixed shapes before they become a path. The token works once
// (frontend/lib/reports/docs.ts). The document is the app's own template, but it carries crawled titles, link texts and
// AI text, so the page that shows it is treated as hostile: see open() in chrome.mjs, and the sandboxing policy the
// render route adds (app/api/reports/render/[docId]/route.ts).
//
// Two jobs print at once and the rest wait in a short queue. A job holds its place for at most jobTimeoutMs, and not at
// all once its caller has gone.
import { countPdfPages, templateProblem } from "./print-rules.mjs";

const DOC_ID_RE = /^[a-f0-9]{32}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** One page at 96 dots per inch, so the cover has the page's proportions and text wraps as it will in print. */
const VIEWPORT = { A4: { width: 794, height: 1123 }, Letter: { width: 816, height: 1056 } };
const PAPER = { A4: { paperWidth: 8.27, paperHeight: 11.69 }, Letter: { paperWidth: 8.5, paperHeight: 11 } };
const COVER_WIDTH = 640; // a Library card's picture

export class PrintError extends Error {
  /** @param {"timeout" | "render_failed" | "busy" | "stopped"} code */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
export const STATUS_FOR = { timeout: 504, render_failed: 502, busy: 503, stopped: 503 };

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new PrintError("timeout", message)), ms); })]).finally(() => clearTimeout(timer));
}

/** An address for the log, without its query: that's where the one-time token is. */
function forLog(url) {
  try {
    const u = new URL(url);
    return u.protocol === "data:" ? "data:…" : `${u.origin}${u.pathname}`;
  } catch {
    return "(unreadable address)";
  }
}

/**
 * The job a request asks for, or `{ status, error, message? }` to send back.
 */
export function readJob(body) {
  const no = (error, message) => ({ status: 400, error, ...(message ? { message } : {}) });
  if (!body || typeof body !== "object") return no("bad_json");
  const { docId, token, pageSize, landscape, footerHtml, headerHtml } = body;
  if (typeof docId !== "string" || !DOC_ID_RE.test(docId)) return no("bad_doc_id");
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return no("bad_render_token");
  if (typeof pageSize !== "string" || !Object.hasOwn(VIEWPORT, pageSize)) return no("bad_page_size", "pageSize must be A4 or Letter");
  if (landscape !== undefined && typeof landscape !== "boolean") return no("bad_landscape");
  for (const [name, html] of [["footerHtml", footerHtml], ["headerHtml", headerHtml]]) {
    const problem = templateProblem(html);
    if (problem) return no("bad_template", `${name} ${problem}`);
  }
  return { docId, token, pageSize, landscape: landscape === true, footerHtml: footerHtml || "", headerHtml: headerHtml || "" };
}

/**
 * @param {object} opts
 * @param {{ open: Function }} opts.browser  createChrome (chrome.mjs), or a stand-in
 * @param {() => number} opts.getServerPort  read for each job
 * @param {number} [opts.jobTimeoutMs]  the whole job. The default is the steps' own limits plus two seconds: 92 s,
 *   inside the 120 s lib/pdf/print.ts waits
 */
export function createPrinter({ browser, getServerPort, log = () => {}, maxConcurrent = 2, maxQueue = 16, loadTimeoutMs = 20_000, coverTimeoutMs = 10_000, printTimeoutMs = 60_000, jobTimeoutMs = loadTimeoutMs + 1000 + coverTimeoutMs + printTimeoutMs + 1000 }) {
  const queue = [];
  const active = new Set();
  let stopped = false, running = 0, peak = 0, done = 0;

  async function runJob(job) {
    // The job ends at its deadline, when its caller goes away or when the launcher stops, whichever comes first. Every
    // wait in render gives up at once, and the page is closed.
    let end;
    const over = new Promise((_, reject) => { end = reject; });
    over.catch(() => {});
    const finish = (err) => { if (!job.over) { job.over = err; end(err); } };
    job.halt = (why) => finish(new PrintError("stopped", why));
    active.add(job);
    const deadline = setTimeout(() => finish(new PrintError("timeout", `the PDF did not finish within ${Math.round(jobTimeoutMs / 1000)} s`)), jobTimeoutMs);
    if (job.cancelled) job.halt("the caller stopped waiting");
    const size = VIEWPORT[job.pageSize];
    const opening = browser.open({
      target: job.target, width: job.landscape ? size.height : size.width, height: job.landscape ? size.width : size.height,
      blocked: (type, url) => log(`blocked ${type || "request"} ${forLog(url)}`),
    });
    try {
      let page;
      try {
        page = await Promise.race([opening, over]);
      } catch (err) {
        if (job.over) throw job.over;
        throw new PrintError("render_failed", `the browser didn't open a page (${err.message})`);
      }
      return await Promise.race([render(job, page, over), over]);
    } finally {
      clearTimeout(deadline);
      finish(new PrintError("stopped", "the job is over"));
      active.delete(job);
      void opening.then((page) => page.close(), () => {});
    }
  }

  async function render(job, page, over) {
    const wait = (promise, ms, message) => withTimeout(Promise.race([promise, over]), ms, message);
    const started = Date.now();
    let status;
    try {
      status = await wait(page.load(), loadTimeoutMs, `the report did not load within ${Math.round(loadTimeoutMs / 1000)} s`);
    } catch (err) {
      if (err instanceof PrintError) throw err;
      throw new PrintError("render_failed", `the report did not load (${err.message})`.replaceAll(job.token, "…"));
    }
    if (status !== 200) throw new PrintError("render_failed", `the report page answered ${status || "nothing"}`);

    try {
      await wait(page.settle(), Math.max(1000, loadTimeoutMs - (Date.now() - started)), "timed out");
    } catch (err) {
      if (job.over) throw job.over;
      // The page itself has loaded. A font that never arrives prints in its fallback, which beats no PDF at all.
      log(`printing without waiting for every font and image (${err.message})`);
    }

    let cover = null;
    try {
      cover = await wait(page.cover(COVER_WIDTH), coverTimeoutMs, "timed out");
    } catch (err) {
      if (job.over) throw job.over;
      log(`no cover picture: ${err.message}`); // the Library shows the report's name instead
    }

    const { footerHtml: footer, headerHtml: header } = job;
    let pdf;
    try {
      pdf = await wait(page.print({
        ...PAPER[job.pageSize],
        landscape: job.landscape,
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: !!(footer || header),
        // Chrome fills an absent template with its own date, title and address, so the side that wasn't given is an empty element.
        ...(footer || header ? { headerTemplate: header || "<span></span>", footerTemplate: footer || "<span></span>" } : {}),
        // The outline (bookmarks from the headings) is only made for a tagged PDF.
        generateTaggedPDF: true,
        generateDocumentOutline: true,
      }), printTimeoutMs, `printing did not finish within ${Math.round(printTimeoutMs / 1000)} s`);
    } catch (err) {
      if (err instanceof PrintError) throw err;
      throw new PrintError("render_failed", `printing failed (${err.message})`);
    }
    if (page.gone()) throw new PrintError("render_failed", page.gone());
    if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new PrintError("render_failed", "printing returned something that is not a PDF");
    return { pdfBase64: pdf.toString("base64"), coverPngBase64: cover?.length ? cover.toString("base64") : null, pages: countPdfPages(pdf) };
  }

  function pump() {
    while (!stopped && running < maxConcurrent && queue.length) {
      const job = queue.shift();
      if (job.cancelled) { job.reject(new PrintError("stopped", "the caller stopped waiting")); continue; }
      running++;
      peak = Math.max(peak, running);
      runJob(job).then(job.resolve, job.reject).finally(() => { running--; done++; pump(); });
    }
  }

  return {
    /** Prints one job from readJob. `onCancel` gets the function to call when nobody waits for it any more. */
    print(asked, onCancel = () => {}) {
      const port = Number(getServerPort()) || 0;
      if (!port) return Promise.reject(new PrintError("stopped", "the app isn't running"));
      if (stopped) return Promise.reject(new PrintError("stopped", "the launcher is stopping"));
      if (queue.length >= maxQueue) return Promise.reject(new PrintError("busy", "too many PDFs are waiting to print"));
      const job = { ...asked, target: `http://127.0.0.1:${port}/api/reports/render/${asked.docId}?t=${asked.token}`, cancelled: false, over: null, halt: null };
      onCancel(() => { job.cancelled = true; job.halt?.("the caller stopped waiting"); });
      const started = Date.now();
      return new Promise((resolve, reject) => { Object.assign(job, { resolve, reject }); queue.push(job); pump(); }).then(
        (out) => { log(`printed ${asked.docId}: ${out.pages} page${out.pages === 1 ? "" : "s"} in ${Date.now() - started} ms`); return out; },
        (err) => { log(`${asked.docId} failed (${err.code}): ${err.message}`); throw err; },
      );
    },
    stats: () => ({ running, queued: queue.length, peak, done }),
    stop() {
      stopped = true;
      for (const job of queue.splice(0)) job.reject(new PrintError("stopped", "the launcher is stopping"));
      for (const job of active) job.halt("the launcher is stopping");
    },
  };
}
