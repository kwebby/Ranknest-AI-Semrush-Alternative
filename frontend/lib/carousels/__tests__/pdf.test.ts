// The LinkedIn PDF export (lib/carousels/pdf.ts) and its route, on a REAL PGlite in the run's
// scratch data folder:
//   buildCarouselPdfHtml   one full-bleed page per painted slide, @page sized by ratio, escaping,
//                          the image URL allowlist
//   exportCarouselPdf      not found / nothing painted / no browser to print with (the print view kept and
//                          served once) / printed and filed in the Library / a missing image /
//                          a failed print / an abort / an unchanged carousel handed back its PDF
//                          (again later, or alongside), a changed one printed anew
//   the stored ratio       only a ratio the app knows is saved; anything else prints as 4:5
//   the Library tabs       the Carousels tab lists the deck and its PDF, PDFs the PDF; its count
//                          says "items", not "carousels"
//   POST /api/carousels/[id]/pdf   statuses, scoping, the same-site guard
// The print service is a local HTTP server that does what the app's own print service does: it loads the render document through the real render route with the one-time token it was
// handed, fetches every image the document names through the real image routes, and answers a
// canned PDF with one page per image.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { countLabel, sectionByKey } from "@/components/library/format";
import { brainScopeOf } from "@/lib/brain/scope";
import { pg } from "@/lib/db/pg";
import { libraryPath } from "@/lib/library/files";
import { deleteLibraryItem, getLibraryItem, listLibrary } from "@/lib/library/store";
import { renderDocsDir } from "@/lib/reports/docs";
import {
  buildCarouselPdfHtml,
  carouselPdfFileName,
  carouselPdfFingerprint,
  carouselPdfImageUrl,
  carouselPageSize,
  escapeHtml,
  exportCarouselPdf,
} from "../pdf";
import { createCarousel, getCarousel, updateCarousel } from "../store";
import { RATIO_DIMS, type CarouselDoc, type CarouselRatio, type CarouselSlide } from "../types";
import { fakePdf, slidePng } from "./fixtures";

const pdfRoute = await import("../../../app/api/carousels/[id]/pdf/route");
const renderRoute = await import("../../../app/api/reports/render/[docId]/route");
const imageRoutes: Record<string, { GET: (req: NextRequest) => Promise<Response> }> = {
  "/api/carousels/img": await import("../../../app/api/carousels/img/route"),
  "/api/thumbs/file": await import("../../../app/api/thumbs/file/route"),
  "/api/carousels/file": await import("../../../app/api/carousels/file/route"),
};

const ORIGIN = "http://127.0.0.1:7171";
const PROPERTY = "sc-domain:kelmio.example";
const SCOPE = brainScopeOf(PROPERTY);
const DATA = process.env.SEOFY_DATA_DIR as string;

/* ───────────────────────────── fixtures ───────────────────────────── */

const RED = slidePng(40, 50, [220, 40, 40]);
const GREEN = slidePng(40, 50, [40, 180, 80]);
const BLUE = slidePng(40, 50, [40, 80, 220]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** A generated slide, as lib/ai/image writes one: carousel-images/<uuid>.png. */
function generated(png: Buffer): string {
  const name = `${randomUUID()}.png`;
  mkdirSync(path.join(DATA, "carousel-images"), { recursive: true });
  writeFileSync(path.join(DATA, "carousel-images", name), png);
  return `/api/carousels/img?name=${name}`;
}

/** An OpenRouter result, as lib/ai/image-openrouter stores one: thumb-files/generated/<id>.<ext>. */
function openRouter(png: Buffer): string {
  const name = `generated/${randomUUID().replace(/-/g, "")}.png`;
  mkdirSync(path.join(DATA, "thumb-files", "generated"), { recursive: true });
  writeFileSync(path.join(DATA, "thumb-files", name), png);
  return `/api/thumbs/file?name=${encodeURIComponent(name)}`;
}

/** An upload, as lib/carousels/files saves one into a template folder. */
function uploaded(png: Buffer): string {
  const name = `u-${randomUUID().slice(0, 8)}/1.png`;
  mkdirSync(path.join(DATA, "carousel-files", name.split("/")[0]), { recursive: true });
  writeFileSync(path.join(DATA, "carousel-files", name), png);
  return `/api/carousels/file?name=${encodeURIComponent(name)}`;
}

const slide = (i: number, imageUrl: string | null, headline = `Point ${i + 1}`): CarouselSlide => ({
  id: `s${i}`,
  index: i,
  role: i === 0 ? "hook" : "body",
  headline,
  body: "",
  visual: "",
  imagePrompt: "",
  imageUrl,
  status: imageUrl ? "ready" : "draft",
});

async function seed(title: string, urls: (string | null)[], ratio: CarouselRatio = "4:5", property: string | null = PROPERTY): Promise<CarouselDoc> {
  const doc = await createCarousel({
    property,
    title,
    presetId: "",
    ratio,
    quality: "medium",
    source: { kind: "topic", topic: title },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides: urls.map((u, i) => slide(i, u)),
  });
  assert.ok(doc, "the carousel was saved");
  return doc;
}

const renderDocs = () => (existsSync(renderDocsDir()) ? readdirSync(renderDocsDir()) : []);
const srcs = (html: string) => [...html.matchAll(/<img src="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));

/* ───────────────────────────── the print service, played locally ───────────────────────────── */

const PRINT_TOKEN = "p".repeat(43);
/** "gate": each print waits until the test calls its entry in `gates`, then answers as "ok". */
type PrintMode = "ok" | "fail" | "hang" | "gate";
const printer: {
  server: Server | null;
  url: string;
  mode: PrintMode;
  calls: { pageSize: string; html: string; status: number; images: number[] }[];
  gates: (() => void)[];
} = { server: null, url: "", mode: "ok", calls: [], gates: [] };

before(async () => {
  await pg();
  printer.server = createServer((request, response) => {
    let raw = "";
    request.on("data", (c) => (raw += c));
    request.on("end", async () => {
      const send = (status: number, body: unknown) => {
        if (response.destroyed) return;
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (request.url !== "/print" || request.headers.authorization !== `Bearer ${PRINT_TOKEN}`) return send(401, { error: "unauthorized" });
      const { docId, token, pageSize } = JSON.parse(raw) as { docId: string; token: string; pageSize: string };
      // What the hidden print window does: load the one URL, once, with the token it was given…
      const res = await renderRoute.GET(
        new NextRequest(`${ORIGIN}/api/reports/render/${docId}?t=${token}`, { headers: { host: "127.0.0.1:7171", "sec-fetch-site": "none" } }),
        { params: Promise.resolve({ docId }) },
      );
      const html = await res.text();
      // …then every image it names, from the app server's own origin.
      const images: number[] = [];
      for (const src of srcs(html)) {
        const url = new URL(src, ORIGIN);
        const handler = imageRoutes[url.pathname];
        images.push(handler ? (await handler.GET(new NextRequest(url, { headers: { host: "127.0.0.1:7171", "sec-fetch-site": "cross-site" } }))).status : 0);
      }
      printer.calls.push({ pageSize, html, status: res.status, images });
      if (printer.mode === "hang") return; // never answers; the caller gives up
      if (printer.mode === "gate") await new Promise<void>((open) => printer.gates.push(open));
      if (printer.mode === "fail" || res.status !== 200) return send(500, { error: "render_failed", message: "the page crashed" });
      send(200, { pdfBase64: fakePdf(images.length, docId).toString("base64"), coverPngBase64: slidePng(8, 10, [0, 0, 0]).toString("base64"), pages: images.length });
    });
  });
  await new Promise<void>((resolve) => printer.server!.listen(0, "127.0.0.1", resolve));
  printer.url = `http://127.0.0.1:${(printer.server!.address() as AddressInfo).port}/`;
});

after(async () => {
  printer.server?.closeAllConnections();
  printer.server?.close();
  // In its turn, behind any query still running (the Brain saves after a test has ended): PGlite
  // closed in the middle of one never comes back from it, at 100% CPU.
  const db = await pg().catch(() => null);
  await db?.exclusive((raw) => raw.close()).catch(() => undefined);
});

function canPrint(on: boolean): void {
  if (on) {
    process.env.SEOFY_PRINT_URL = printer.url;
    process.env.SEOFY_PRINT_TOKEN = PRINT_TOKEN;
  } else {
    delete process.env.SEOFY_PRINT_URL;
    delete process.env.SEOFY_PRINT_TOKEN;
  }
}

afterEach(() => {
  canPrint(false);
  printer.mode = "ok";
  printer.calls = [];
  for (const open of printer.gates.splice(0)) open();
});

/** Waits (up to 2 s) until `ready()` holds. */
async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ready(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ready(), "waited for the print service");
}

const livePdfs = async (scope: string, sourceId: string) =>
  (await listLibrary({ scope, kinds: ["pdf"], limit: 100 })).items.filter((i) => i.sourceId === sourceId);

/* ───────────────────────────── the print document ───────────────────────────── */

describe("the print document", () => {
  const doc = (slides: (string | null)[], ratio: CarouselRatio = "4:5", title = "Seven SEO myths") => ({
    title,
    ratio,
    slides: slides.map((u, i) => slide(i, u)),
  });

  it("one full-bleed page per painted slide, in order, sized by @page for each ratio", () => {
    const a = "/api/carousels/img?name=aaaaaaaa-0000-4000-8000-000000000001.png";
    const b = "/api/carousels/img?name=aaaaaaaa-0000-4000-8000-000000000002.png";
    // 4:5 is 1088 × 1360, not 1080 × 1350: Chromium prints a side exactly only when it is a
    // multiple of 8 px (6 pt), and 1350 px left a 0.54 pt white strip under every slide.
    for (const [ratio, w, h] of [["4:5", 1088, 1360], ["1:1", 1080, 1080], ["9:16", 1080, 1920]] as const) {
      const out = buildCarouselPdfHtml(doc([a, null, "", b], ratio));
      assert.deepEqual(out.size, { w, h }, ratio);
      assert.ok(out.html.includes(`@page { size: ${w}px ${h}px; margin: 0; }`), ratio);
      assert.ok(out.html.includes(`.page { position: relative; width: ${w}px; height: ${h}px;`), ratio);
      assert.ok(out.html.includes("object-fit: cover"));
      // Every page breaks after itself but the last, which would print a blank one.
      assert.ok(out.html.includes(".page:last-of-type { break-after: auto; }"));
      assert.deepEqual(out.pages, [
        { index: 0, url: a },
        { index: 3, url: b },
      ]);
      assert.deepEqual(out.skipped, [
        { index: 1, reason: "unpainted" },
        { index: 2, reason: "unpainted" },
      ]);
      assert.deepEqual(srcs(out.html), [a, b]);
      assert.equal((out.html.match(/<div class="page">/g) ?? []).length, 2);
    }
    for (const ratio of ["4:5", "1:1", "9:16"] as const) {
      const { w, h } = carouselPageSize(ratio);
      const target = RATIO_DIMS[ratio];
      assert.equal(w * target.h, h * target.w, `${ratio}: the ratio is exact`);
      assert.ok(w % 8 === 0 && h % 8 === 0, `${ratio}: whole multiples of 6 pt`);
      assert.ok(Math.abs(w - target.w) <= 8, `${ratio}: within a step of the target`);
    }
    assert.deepEqual(carouselPageSize("16:9"), { w: 1088, h: 1360 }, "an unknown ratio prints as 4:5");
    assert.deepEqual(buildCarouselPdfHtml(doc([a], "2:3" as CarouselRatio)).size, { w: 1088, h: 1360 });
  });

  it("a ratio that is not one of the table's own keys prints as 4:5, never NaN", () => {
    const a = "/api/carousels/img?name=aaaaaaaa-0000-4000-8000-000000000001.png";
    for (const ratio of ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf", "16:9", "", null, 42]) {
      assert.deepEqual(carouselPageSize(ratio as string), { w: 1088, h: 1360 }, String(ratio));
      const { html, size } = buildCarouselPdfHtml(doc([a], ratio as CarouselRatio));
      assert.deepEqual(size, { w: 1088, h: 1360 }, String(ratio));
      assert.ok(!html.includes("NaN"), String(ratio));
      assert.ok(html.includes("@page { size: 1088px 1360px; margin: 0; }"), String(ratio));
    }
  });

  it("the fingerprint follows the document, the images and the property", () => {
    const a = "/api/carousels/img?name=aaaaaaaa-0000-4000-8000-000000000001.png";
    const b = "/api/carousels/img?name=aaaaaaaa-0000-4000-8000-000000000002.png";
    const html = buildCarouselPdfHtml(doc([a, b])).html;
    const fp = carouselPdfFingerprint(html, ["x", "y"], PROPERTY);
    assert.match(fp, /^[a-f0-9]{64}$/);
    assert.equal(carouselPdfFingerprint(buildCarouselPdfHtml(doc([a, b])).html, ["x", "y"], PROPERTY), fp, "the same carousel");
    assert.notEqual(carouselPdfFingerprint(html, ["y", "x"], PROPERTY), fp, "the images in another order");
    assert.notEqual(carouselPdfFingerprint(html, ["x", "z"], PROPERTY), fp, "a slide repainted under the same name");
    assert.notEqual(carouselPdfFingerprint(buildCarouselPdfHtml(doc([a, b], "4:5", "Other")).html, ["x", "y"], PROPERTY), fp, "the title");
    assert.notEqual(carouselPdfFingerprint(buildCarouselPdfHtml(doc([a, b], "1:1")).html, ["x", "y"], PROPERTY), fp, "the page size");
    assert.notEqual(carouselPdfFingerprint(buildCarouselPdfHtml(doc([b, a])).html, ["x", "y"], PROPERTY), fp, "the slide order");
    assert.notEqual(carouselPdfFingerprint(html, ["x", "y"], null), fp, "the property");
  });

  it("nothing painted is no pages", () => {
    const out = buildCarouselPdfHtml(doc([null, "", null]));
    assert.equal(out.pages.length, 0);
    assert.equal(out.skipped.length, 3);
    assert.ok(!out.html.includes("<img"));
  });

  it("escapes the title, the alt text and everything else it prints", () => {
    const a = "/api/carousels/img?name=aaaaaaaa-0000-4000-8000-000000000001.png";
    const evil = `</title><script>alert(1)</script><img src=x onerror=alert(2)> "q" 'a' & co`;
    const d = doc([a], "4:5", evil);
    d.slides[0].headline = `"><img src="https://evil.example/x.png" onerror=alert(3)>`;
    const { html } = buildCarouselPdfHtml(d);
    assert.ok(!/<script/i.test(html));
    assert.ok(!html.includes("<img src=x"));
    assert.ok(!html.includes("evil.example/x.png\""));
    assert.equal((html.match(/<img /g) ?? []).length, 1, "only the slide's own image tag");
    assert.ok(html.includes("<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt; &quot;q&quot; &#39;a&#39; &amp; co</title>"));
    assert.ok(html.includes(`alt="Slide 1 of 1: &quot;&gt;&lt;img src=&quot;https://evil.example/x.png&quot; onerror=alert(3)&gt;"`));
    assert.equal(escapeHtml("a\u0000b<\u0007"), "ab&lt;");
    assert.ok(buildCarouselPdfHtml(doc([a], "4:5", "   ")).html.includes("<title>Carousel</title>"));
  });

  it("lets through only the three URL forms the app writes slides under, rebuilt from a checked name", () => {
    const ok = [
      ["/api/carousels/img?name=0f1e2d3c-0000-4000-8000-00000000abcd.png", "/api/carousels/img?name=0f1e2d3c-0000-4000-8000-00000000abcd.png"],
      ["/api/thumbs/file?name=generated%2Fabc123.webp", "/api/thumbs/file?name=generated%2Fabc123.webp"],
      ["/api/thumbs/file?name=generated/abc123.jpg", "/api/thumbs/file?name=generated%2Fabc123.jpg"],
      ["/api/carousels/file?name=u-1a2b3c4d%2F2.jpeg", "/api/carousels/file?name=u-1a2b3c4d%2F2.jpeg"],
      ["  /api/carousels/file?name=photo_1.png  ", "/api/carousels/file?name=photo_1.png"],
    ];
    for (const [raw, want] of ok) assert.equal(carouselPdfImageUrl(raw), want, raw);
    const refused = [
      "https://evil.example/a.png",
      "http://127.0.0.1:7171/api/carousels/img?name=a.png",
      "//evil.example/api/carousels/img?name=a.png",
      "/\\evil.example/a.png",
      "data:image/png;base64,iVBORw0KGgo=",
      "javascript:alert(1)",
      "/carousel-refs/quiet-mono/01.webp",
      "/api/library/file?name=2026-10%2Fabc.png",
      "/api/carousels/img?name=../../etc/passwd",
      "/api/carousels/img?name=%2e%2e%2f%2e%2e%2fsecret.png",
      "/api/carousels/file?name=..%2F..%2F.env.local",
      "/api/carousels/file?name=a%2Fb%2Fc.png",
      "/api/carousels/img?name=a.png&x=1",
      "/api/carousels/img?name=a.png#frag",
      "/api/carousels/img?name=a.svg",
      "/api/carousels/img?name=a.html",
      "/api/carousels/img?name=%E0%A4%A.png",
      "/API/carousels/img?name=a.png",
      "/api/carousels/img?other=a.png",
      "",
    ];
    for (const raw of refused) assert.equal(carouselPdfImageUrl(raw), null, raw);
    assert.equal(carouselPdfImageUrl(42), null);
    assert.equal(carouselPdfImageUrl(null), null);

    const out = buildCarouselPdfHtml(doc([ok[0][0], refused[0], refused[4], ok[1][0], refused[8], null, ok[3][0]]));
    assert.deepEqual(out.pages.map((p) => p.index), [0, 3, 6]);
    assert.deepEqual(out.skipped, [
      { index: 1, reason: "unsupported_url" },
      { index: 2, reason: "unsupported_url" },
      { index: 4, reason: "unsupported_url" },
      { index: 5, reason: "unpainted" },
    ]);
    const shown = srcs(out.html);
    assert.deepEqual(shown, [ok[0][1], ok[1][1], ok[3][1]]);
    assert.ok(shown.every((s) => /^\/api\/(carousels\/img|thumbs\/file|carousels\/file)\?name=[^&"<>]+$/.test(s)));
    assert.ok(!out.html.includes("evil.example") && !out.html.includes("data:") && !out.html.includes("passwd"));
  });

  it("leaves out the slides the caller could not read", () => {
    const a = "/api/carousels/img?name=aaaaaaaa-0000-4000-8000-000000000001.png";
    const b = "/api/carousels/img?name=aaaaaaaa-0000-4000-8000-000000000002.png";
    const out = buildCarouselPdfHtml(doc([a, b, null]), { missing: new Set([0]) });
    assert.deepEqual(out.pages, [{ index: 1, url: b }]);
    assert.deepEqual(out.skipped, [
      { index: 0, reason: "missing_image" },
      { index: 2, reason: "unpainted" },
    ]);
    assert.ok(out.html.includes(`alt="Slide 1 of 1: Point 2"`), "pages are numbered as printed");
  });

  it("names the file after the title", () => {
    assert.equal(carouselPdfFileName("7 SEO Myths — Busted!"), "7-seo-myths-busted-linkedin.pdf");
    assert.equal(carouselPdfFileName("Café déjà vu"), "cafe-deja-vu-linkedin.pdf");
    assert.equal(carouselPdfFileName("   "), "carousel-linkedin.pdf");
    assert.equal(carouselPdfFileName("日本語"), "carousel-linkedin.pdf");
    assert.equal(carouselPdfFileName("../../etc/passwd"), "etc-passwd-linkedin.pdf");
    assert.ok(carouselPdfFileName("x".repeat(500)).length <= 60 + "-linkedin.pdf".length);
  });
});

/* ───────────────────────────── the export ───────────────────────────── */

describe("exportCarouselPdf", () => {
  it("not_found for a carousel that is not saved, or an id that is not one", async () => {
    for (const id of ["999999", randomUUID(), "../../etc", "", "1; DROP TABLE carousels"]) {
      const out = await exportCarouselPdf(id, { scope: SCOPE });
      assert.deepEqual(out, { ok: false, reason: "not_found", message: "That carousel is no longer saved." }, id);
    }
  });

  it("no_painted_slides when nothing is painted, or nothing painted can be printed", async () => {
    canPrint(true);
    const blank = await seed("Script only", [null, null, ""]);
    const a = await exportCarouselPdf(blank.id, { scope: SCOPE });
    assert.equal(a.ok, false);
    assert.equal(!a.ok && a.reason, "no_painted_slides");
    assert.match(!a.ok ? a.message : "", /Paint at least one slide/);

    const foreign = await seed("Foreign images", ["https://evil.example/a.png", "data:image/png;base64,AAAA"]);
    const b = await exportCarouselPdf(String(foreign.seq), { scope: SCOPE });
    assert.equal(!b.ok && b.reason, "no_painted_slides");

    const gone = await seed("Files gone", [`/api/carousels/img?name=${randomUUID()}.png`]);
    const c = await exportCarouselPdf(gone.id, { scope: SCOPE });
    assert.equal(!c.ok && c.reason, "no_painted_slides");
    assert.match(!c.ok ? c.message : "", /are gone/);
    assert.equal(printer.calls.length, 0, "nothing was printed");
  });

  it("without a browser to print with: pdf_unavailable, and the print view is kept and served once", async () => {
    const doc = await seed("Browser fallback", [generated(RED), null, generated(GREEN)], "1:1");
    const before = new Set(renderDocs());
    const out = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.equal(out.reason, "pdf_unavailable");
    assert.match(out.message, /needs Chrome, Edge, Brave or Chromium on this computer/);
    const m = /^\/api\/reports\/render\/([a-f0-9]{32})\?t=([A-Za-z0-9_-]{43})$/.exec(out.renderUrl ?? "");
    assert.ok(m, out.renderUrl);
    const kept = renderDocs().filter((d) => !before.has(d));
    assert.deepEqual(kept, [m[1]], "the document stays for the browser's Save as PDF");

    const open = () =>
      renderRoute.GET(new NextRequest(`${ORIGIN}${out.renderUrl}`, { headers: { host: "127.0.0.1:7171", "sec-fetch-site": "none" } }), {
        params: Promise.resolve({ docId: m[1] }),
      });
    const first = await open();
    assert.equal(first.status, 200);
    assert.match(first.headers.get("content-security-policy") ?? "", /img-src data: 'self'/);
    const html = await first.text();
    assert.ok(html.includes("@page { size: 1080px 1080px; margin: 0; }"));
    assert.deepEqual(srcs(html), [doc.slides[0].imageUrl, doc.slides[2].imageUrl]);
    assert.equal((await open()).status, 401, "the link works once");
  });

  it("prints and files the PDF in the Library, slide 1 as its cover", async () => {
    canPrint(true);
    const urls = [generated(RED), null, openRouter(GREEN), uploaded(BLUE)];
    const doc = await seed("Seven SEO myths, busted", urls);
    const before = new Set(renderDocs());
    const out = await exportCarouselPdf(String(doc.seq), { scope: SCOPE });
    assert.equal(out.ok, true, JSON.stringify(out));
    if (!out.ok) return;

    // What the print service was handed and what it loaded.
    assert.equal(printer.calls.length, 1);
    const call = printer.calls[0];
    assert.equal(call.pageSize, "A4", "only validated: the document's @page size wins");
    assert.equal(call.status, 200);
    assert.ok(call.html.includes("@page { size: 1088px 1360px; margin: 0; }"));
    assert.deepEqual(srcs(call.html), [urls[0], urls[2], urls[3]]);
    assert.deepEqual(call.images, [200, 200, 200], "every image loads from the app's own routes");

    assert.equal(out.pages, 3);
    assert.equal(out.fileName, "seven-seo-myths-busted-linkedin.pdf");
    assert.equal(out.title, "Seven SEO myths, busted — LinkedIn PDF");
    assert.ok(out.bytes > 0);
    assert.deepEqual(out.skipped, [{ index: 1, reason: "unpainted" }]);
    assert.ok(out.librarySeq && out.librarySeq > 0);
    assert.equal(out.viewHref, `/library/item/${out.librarySeq}`);
    assert.match(out.downloadHref, /^\/api\/library\/file\?name=\d{4}-\d{2}%2F[a-f0-9]{64}\.pdf&id=[0-9a-f-]{36}&download=1$/);

    const item = await getLibraryItem(out.libraryId, SCOPE);
    assert.ok(item, "filed under the scope it was given");
    assert.equal(item.kind, "pdf");
    assert.equal(item.mime, "application/pdf");
    assert.equal(item.origin, "carousel");
    assert.equal(item.sourceKind, "carousel");
    assert.equal(item.sourceId, doc.id);
    assert.equal(item.property, PROPERTY);
    assert.equal(item.scope, SCOPE);
    assert.equal(item.title, out.title);
    assert.equal(item.bytes, out.bytes);
    assert.equal(item.preview.pages, 3);
    // The cover is slide 1's own bytes, stored in the Library — not the A4 capture.
    assert.equal(typeof item.preview.cover, "string");
    assert.equal(item.preview.cover, `${String(item.preview.cover).split("/")[0]}/${sha(RED)}.png`);
    assert.ok(existsSync(libraryPath(String(item.preview.cover)) ?? ""), "the cover file is there");
    assert.equal(item.meta.report, "carousel-linkedin-pdf");
    assert.deepEqual(item.meta.slides, [1, 3, 4]);
    assert.equal(await getLibraryItem(out.libraryId, "someone-else.com"), null, "not in another Brain");

    assert.deepEqual(renderDocs().filter((d) => !before.has(d)), [], "the render document is gone");
  });

  it("prints 9:16 and 1:1 at their own sizes", async () => {
    canPrint(true);
    for (const [ratio, size] of [["9:16", "1080px 1920px"], ["1:1", "1080px 1080px"]] as const) {
      const doc = await seed(`Ratio ${ratio}`, [generated(GREEN), generated(BLUE)], ratio);
      const out = await exportCarouselPdf(doc.id, { scope: SCOPE });
      assert.equal(out.ok, true, ratio);
      assert.ok(printer.calls.at(-1)?.html.includes(`@page { size: ${size}; margin: 0; }`), ratio);
    }
  });

  it("a slide whose image file is gone is left out, not printed as an empty page", async () => {
    canPrint(true);
    const missing = `/api/carousels/img?name=${randomUUID()}.png`;
    const notAnImage = generated(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"));
    const doc = await seed("One gone", [missing, generated(BLUE), notAnImage, generated(GREEN)]);
    const out = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.equal(out.ok, true, JSON.stringify(out));
    if (!out.ok) return;
    assert.equal(out.pages, 2);
    assert.deepEqual(out.skipped, [
      { index: 0, reason: "missing_image" },
      { index: 2, reason: "missing_image" },
    ]);
    assert.deepEqual(srcs(printer.calls[0].html), [doc.slides[1].imageUrl, doc.slides[3].imageUrl]);
    // The first slide that prints is the cover.
    const item = await getLibraryItem(out.libraryId, SCOPE);
    assert.ok(String(item?.preview.cover).endsWith(`/${sha(BLUE)}.png`));
  });

  it("a failed print is `failed`, saves nothing and leaves no document behind", async () => {
    canPrint(true);
    printer.mode = "fail";
    const doc = await seed("Printer crash", [generated(RED)]);
    const before = new Set(renderDocs());
    const pdfsBefore = (await listLibrary({ scope: SCOPE, kinds: ["pdf"], limit: 100 })).items.length;
    const out = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.deepEqual(out, { ok: false, reason: "failed", message: "The PDF could not be printed. Try again." });
    assert.deepEqual(renderDocs().filter((d) => !before.has(d)), []);
    assert.equal((await listLibrary({ scope: SCOPE, kinds: ["pdf"], limit: 100 })).items.length, pdfsBefore);
  });

  it("an abort rejects with its reason, before or during the print, and saves nothing", async () => {
    canPrint(true);
    const doc = await seed("Stopped", [generated(RED), generated(GREEN)]);
    const pdfsBefore = (await listLibrary({ scope: SCOPE, kinds: ["pdf"], limit: 100 })).items.length;
    const before = new Set(renderDocs());

    const early = new AbortController();
    early.abort(new Error("stopped before"));
    await assert.rejects(exportCarouselPdf(doc.id, { scope: SCOPE, signal: early.signal }), /stopped before/);

    printer.mode = "hang";
    const mid = new AbortController();
    const running = exportCarouselPdf(doc.id, { scope: SCOPE, signal: mid.signal });
    for (let i = 0; i < 200 && !printer.calls.length; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(printer.calls.length, 1, "the print had started");
    mid.abort(new Error("stopped mid-print"));
    await assert.rejects(running, /stopped mid-print/);

    assert.deepEqual(renderDocs().filter((d) => !before.has(d)), []);
    assert.equal((await listLibrary({ scope: SCOPE, kinds: ["pdf"], limit: 100 })).items.length, pdfsBefore);
  });

  it("an unchanged carousel exported again hands back its PDF; a changed one is printed anew", async () => {
    canPrint(true);
    const doc = await seed("Exported twice", [generated(RED), null, generated(GREEN)]);
    const first = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.ok(first.ok, JSON.stringify(first));
    assert.equal(first.reused, false);
    const item = await getLibraryItem(first.libraryId, SCOPE);
    assert.match(String(item?.meta.fingerprint), /^[a-f0-9]{64}$/);

    // Exported again later. The fake print service answers different bytes for every print, as
    // Chromium does a second later (its CreationDate), so the PDF's own sha256 cannot tell.
    const again = await exportCarouselPdf(String(doc.seq), { scope: SCOPE });
    assert.ok(again.ok, JSON.stringify(again));
    assert.equal(again.reused, true);
    for (const key of ["libraryId", "librarySeq", "title", "fileName", "pages", "bytes", "downloadHref", "viewHref", "skipped"] as const) {
      assert.deepEqual(again[key], first[key], key);
    }
    assert.equal(printer.calls.length, 1, "printed once");
    assert.equal((await livePdfs(SCOPE, doc.id)).length, 1, "one item");

    // Another Brain files its own.
    const elsewhere = await exportCarouselPdf(doc.id, { scope: "third.example" });
    assert.ok(elsewhere.ok && !elsewhere.reused && elsewhere.libraryId !== first.libraryId);

    // A new title is a new PDF.
    await updateCarousel(doc.id, { title: "Exported twice, retitled" });
    const retitled = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.ok(retitled.ok && !retitled.reused && retitled.libraryId !== first.libraryId, "retitled");

    // So is a slide repainted in place: the same file name with other bytes behind it.
    const name = new URL(String(doc.slides[2].imageUrl), ORIGIN).searchParams.get("name") as string;
    writeFileSync(path.join(DATA, "carousel-images", name), BLUE);
    const repainted = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.ok(repainted.ok && !repainted.reused && repainted.libraryId !== retitled.libraryId, "repainted");
    const repaintedAgain = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.ok(repaintedAgain.ok && repaintedAgain.reused && repaintedAgain.libraryId === repainted.libraryId);

    // A deleted PDF is never handed back.
    assert.equal((await deleteLibraryItem(repainted.libraryId, SCOPE)).ok, true);
    const afterDelete = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.ok(afterDelete.ok && !afterDelete.reused && afterDelete.libraryId !== repainted.libraryId, "after a delete");
    assert.equal(printer.calls.length, 5, "the first, another Brain's, the retitled, the repainted and the one after the delete");

    // With nothing to print with, an unchanged carousel still gets the PDF it already has.
    canPrint(false);
    const offline = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.ok(offline.ok && offline.reused && offline.libraryId === afterDelete.libraryId, JSON.stringify(offline));
  });

  it("two exports of the same carousel at once file one PDF", async () => {
    canPrint(true);
    printer.mode = "gate";
    const doc = await seed("Exported alongside", [generated(RED), generated(GREEN)]);
    const a = exportCarouselPdf(doc.id, { scope: SCOPE });
    await until(() => printer.gates.length === 1);
    // The second starts while the first is printing: nothing is filed yet when it looks.
    const b = exportCarouselPdf(doc.id, { scope: SCOPE });
    await until(() => printer.gates.length === 2);
    printer.gates[0]();
    const first = await a;
    printer.gates[1]();
    const second = await b;
    assert.ok(first.ok && second.ok, JSON.stringify([first, second]));
    assert.equal(first.reused, false);
    assert.equal(second.reused, true, "the one that finished printing second hands back the first's PDF");
    assert.equal(second.libraryId, first.libraryId);
    assert.equal((await livePdfs(SCOPE, doc.id)).length, 1);
  });

  it("the Carousels tab lists the deck and its PDF; PDFs lists the PDF; Images does not", async () => {
    canPrint(true);
    const doc = await seed("Tabbed deck", [generated(RED), generated(GREEN)]);
    const out = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.ok(out.ok);
    const tab = async (key: string) => {
      const s = sectionByKey(key);
      return (await listLibrary({ scope: SCOPE, kinds: s.kinds, sources: s.sources, origins: s.origins, limit: 100 })).items;
    };
    const carousels = await tab("carousels");
    assert.ok(carousels.some((i) => i.source === "carousel" && i.id === doc.id), "the deck");
    assert.ok(carousels.some((i) => i.source === "library" && i.id === out.libraryId), "its PDF");
    assert.ok(carousels.every((i) => i.origin === "carousel"));
    assert.ok((await tab("pdfs")).some((i) => i.id === out.libraryId));
    assert.ok((await tab("all")).some((i) => i.id === out.libraryId));
    assert.ok(!(await tab("images")).some((i) => i.id === out.libraryId));
    assert.ok((await tab("images")).some((i) => i.id === doc.id), "the deck is still an image collection");
    // Decks and PDFs together: the count names neither ("8 carousels" read 3 decks and 5 PDFs).
    const carouselsTab = sectionByKey("carousels");
    assert.equal(countLabel(carouselsTab, carousels.length, false), `${carousels.length} items`);
    assert.equal(countLabel(carouselsTab, 1, false), "1 item");
  });
});

/* ───────────────────────────── the stored ratio ───────────────────────────── */

describe("the stored ratio", () => {
  it("only a ratio the app knows is saved; anything else keeps the one stored", async () => {
    const doc = await seed("Ratio guard", [generated(RED)], "1:1");
    for (const bad of ["constructor", "toString", "__proto__", "16:9", "", 42, null, { w: 1 }]) {
      const out = await updateCarousel(doc.id, { ratio: bad as CarouselRatio, title: "Ratio guard" });
      assert.equal(out?.ratio, "1:1", JSON.stringify(bad));
    }
    assert.equal((await updateCarousel(doc.id, { ratio: "9:16" }))?.ratio, "9:16");
    assert.equal((await getCarousel(doc.id))?.ratio, "9:16");
  });

  it("a ratio stored before that check prints as 4:5", async () => {
    canPrint(true);
    const doc = await seed("Ratio stored by hand", [generated(RED)]);
    const db = await pg();
    assert.ok(db);
    await db.query("UPDATE carousels SET ratio = 'constructor' WHERE id = $1", [doc.id]);
    const out = await exportCarouselPdf(doc.id, { scope: SCOPE });
    assert.ok(out.ok, JSON.stringify(out));
    const html = printer.calls[0].html;
    assert.ok(html.includes("@page { size: 1088px 1360px; margin: 0; }"));
    assert.ok(!html.includes("NaN"));
  });
});

/* ───────────────────────────── the route ───────────────────────────── */

describe("POST /api/carousels/[id]/pdf", () => {
  const post = (id: string, body: unknown, headers: Record<string, string> = {}, query = "") =>
    pdfRoute.POST(
      new NextRequest(`${ORIGIN}/api/carousels/${encodeURIComponent(id)}/pdf${query}`, {
        method: "POST",
        headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", ...headers },
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      }),
      { params: Promise.resolve({ id }) },
    );

  it("200 with the result, filed under the property the page sends", async () => {
    canPrint(true);
    const doc = await seed("Route deck", [generated(RED), generated(BLUE)], "4:5", "https://www.other-site.example/");
    const res = await post(String(doc.seq), { siteUrl: PROPERTY });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const out = (await res.json()) as { ok: boolean; libraryId: string; pages: number };
    assert.equal(out.ok, true);
    assert.equal(out.pages, 2);
    const item = await getLibraryItem(out.libraryId, SCOPE);
    assert.ok(item, "the selected property's Library");
    assert.equal(item.property, "https://www.other-site.example/", "the carousel's own property");

    // ?siteUrl= works too; no property at all is General.
    const q = await post(doc.id, {}, {}, `?siteUrl=${encodeURIComponent("sc-domain:third.example")}`);
    const qo = (await q.json()) as { libraryId: string };
    assert.ok(await getLibraryItem(qo.libraryId, "third.example"));
    const g = await post(doc.id, undefined);
    assert.equal(g.status, 200);
    const go = (await g.json()) as { libraryId: string };
    assert.ok(await getLibraryItem(go.libraryId, ""));
  });

  it("404, 409 and 503 with the print view", async () => {
    const missing = await post("987654", {});
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { ok: false, reason: "not_found", message: "That carousel is no longer saved." });

    const blank = await seed("Route blank", [null, null]);
    const unpainted = await post(blank.id, {});
    assert.equal(unpainted.status, 409);
    assert.equal(((await unpainted.json()) as { reason: string }).reason, "no_painted_slides");

    const doc = await seed("Route browser", [generated(GREEN)]);
    const unavailable = await post(doc.id, {});
    assert.equal(unavailable.status, 503);
    const body = (await unavailable.json()) as { reason: string; renderUrl: string };
    assert.equal(body.reason, "pdf_unavailable");
    assert.match(body.renderUrl, /^\/api\/reports\/render\/[a-f0-9]{32}\?t=/);
  });

  it("500 for a failed print", async () => {
    canPrint(true);
    printer.mode = "fail";
    const doc = await seed("Route crash", [generated(RED)]);
    const res = await post(doc.id, {});
    assert.equal(res.status, 500);
    assert.equal(((await res.json()) as { reason: string }).reason, "failed");
  });

  it("refuses another site, a rebound host, a non-JSON body and malformed JSON", async () => {
    canPrint(true);
    const doc = await seed("Route guard", [generated(RED)]);
    const cross = await post(doc.id, {}, { origin: "https://evil.example", "sec-fetch-site": "cross-site" });
    assert.equal(cross.status, 403);
    const sameSite = await post(doc.id, {}, { origin: "http://127.0.0.1:7072", "sec-fetch-site": "same-site" });
    assert.equal(sameSite.status, 403, "another app on this machine");
    const rebound = await post(doc.id, {}, { host: "attacker.example:7171" });
    assert.equal(rebound.status, 403);
    const text = await post(doc.id, "{}", { "content-type": "text/plain" });
    assert.equal(text.status, 403);
    const bad = await post(doc.id, "{not json");
    assert.equal(bad.status, 400);
    assert.equal(printer.calls.length, 0, "nothing was printed");
  });
});

// The scratch data folder goes with the run (run.mjs); this only keeps a re-run inside one
// process from seeing an earlier run's render documents.
after(() => rmSync(renderDocsDir(), { recursive: true, force: true }));
