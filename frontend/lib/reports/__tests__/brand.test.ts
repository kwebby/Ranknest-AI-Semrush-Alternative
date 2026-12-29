// Report branding (lib/reports/brand): the kit's validation, colour arithmetic, fonts fetched once
// and embedded (offline: the system font), the kit and logo store on a REAL PGlite in the run's
// scratch data folder, and the Settings routes. Google Fonts is a stubbed fetch.
import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { pg } from "@/lib/db/pg";
import { contrast, inkOn, readableOnWhite } from "../brand/color";
import { embedFont, parseGoogleCss, reportFontsDir, resetFontMemory } from "../brand/fonts";
import { resolveReportBrand } from "../brand/resolve";
import {
  ReportBrandError,
  getReportBrandKit,
  readReportLogo,
  reportBrandDir,
  saveReportBrandKit,
  sniffLogo,
  storeReportLogo,
} from "../brand/store";
import { defaultBrandSource, emptyKit, fontFallbackNote, kitIsSet, normalizeHex, sanitizeKit } from "../brand/types";

const brandRoute = await import("../../../app/api/reports/brand/route");
const logoRoute = await import("../../../app/api/reports/brand/logo/route");
const previewRoute = await import("../../../app/api/reports/brand/preview/route");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const SVG = Buffer.from('<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
const ORIGIN = "http://127.0.0.1:7171";

function req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${url}`, {
    method,
    headers: {
      host: "127.0.0.1:7171",
      ...(method === "GET" ? {} : { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/* ───────────────────────────── the kit ───────────────────────────── */

describe("kit validation", () => {
  it("normalizeHex", () => {
    assert.equal(normalizeHex(" #AbC "), "#aabbcc");
    assert.equal(normalizeHex("0b5d4b"), "#0b5d4b");
    for (const bad of ["red", "#12345", "#gggggg", "url(x)", 7, null]) assert.equal(normalizeHex(bad), null);
  });

  it("sanitizeKit keeps what it can check and drops the rest", () => {
    const kit = sanitizeKit({
      name: "  Northwind\u0000 Digital \n ",
      colors: ["#0B5D4B", "nope", "#0b5d4b", "#475569", "#f2c94c", "#000000"],
      headingFont: "comic-sans",
      bodyFont: "lora",
      logo: { file: "../../etc/passwd", mime: "text/html", bytes: 1 },
      preparedBy: "x".repeat(500),
      madeWith: "yes",
      pageSize: "A3",
      updatedAt: { evil: true },
    });
    assert.equal(kit.name, "Northwind Digital");
    assert.deepEqual(kit.colors, ["#0b5d4b", "#475569", "#f2c94c"]);
    assert.equal(kit.headingFont, "system");
    assert.equal(kit.bodyFont, "lora");
    assert.equal(kit.logo, null);
    assert.equal(kit.preparedBy.length, 80);
    assert.equal(kit.madeWith, false);
    assert.equal(kit.pageSize, "A4");
    assert.equal(kit.updatedAt, null);
    const logo = sanitizeKit({ logo: { file: `logo-${"a".repeat(64)}.svg`, mime: "text/html", bytes: 12 } }).logo;
    assert.deepEqual(logo, { file: `logo-${"a".repeat(64)}.svg`, mime: "image/svg+xml", bytes: 12 }, "the type comes from the name");
    assert.equal(kitIsSet(emptyKit()), false);
    assert.equal(defaultBrandSource(emptyKit()), "plain");
    assert.equal(defaultBrandSource({ ...emptyKit(), colors: ["#000000"] }), "kit");
  });

  it("colours: a lemon brand still reads as text; ink picks the readable side", () => {
    const yellow = readableOnWhite("#ffff00");
    assert.ok(contrast(yellow, "#ffffff") >= 4.5);
    assert.equal(readableOnWhite("#0b5d4b"), "#0b5d4b");
    assert.equal(inkOn("#0b5d4b"), "#ffffff");
    assert.equal(inkOn("#f2c94c"), "#111827");
  });
});

/* ───────────────────────────── fonts ───────────────────────────── */

const WOFF2 = (tag: string) => Buffer.concat([Buffer.from("wOF2"), Buffer.from(tag.padEnd(60, "."))]);

/** A css2 answer. `variable`: one file answers every weight (as Google serves variable families). */
function googleCss(family: string, weights: number[], variable = false): string {
  return weights
    .flatMap((w) =>
      ["cyrillic", "latin-ext", "latin"].map(
        (subset) => `/* ${subset} */
@font-face {
  font-family: '${family}';
  font-style: normal;
  font-weight: ${w};
  font-display: swap;
  src: url(https://fonts.gstatic.com/s/${family.toLowerCase().replace(/ /g, "")}/v1/${subset}${variable ? "" : `-${w}`}.woff2) format('woff2');
  unicode-range: U+0000-00FF, U+0131;
}`,
      ),
    )
    .join("\n");
}

function fakeFonts(opts: { variable?: boolean; fail?: boolean } = {}) {
  const calls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (opts.fail) throw new TypeError("fetch failed");
    if (url.startsWith("https://fonts.googleapis.com/css2")) {
      const family = decodeURIComponent(/family=([^:&]+)/.exec(url)![1]).replace(/\+/g, " ");
      return new Response(googleCss(family, [400, 700], opts.variable), { status: 200 });
    }
    if (url.startsWith("https://fonts.gstatic.com/")) return new Response(WOFF2(url), { status: 200 });
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  return { impl, calls };
}

describe("fonts", () => {
  it("parseGoogleCss keeps Latin subsets from gstatic only; nothing it returns is passed through", () => {
    const css =
      googleCss("Inter", [400]) +
      `\n/* latin */\n@font-face { font-family: 'Inter'; font-style: normal; font-weight: 700; src: url(https://evil.example/x.woff2) format('woff2'); unicode-range: U+0000-00FF; }` +
      `\n/* latin */\n@font-face { font-family: 'Other'; font-style: normal; font-weight: 700; src: url(https://fonts.gstatic.com/s/o.woff2) format('woff2'); unicode-range: U+0000-00FF; }` +
      `\n/* latin */\n@font-face { font-family: 'Inter'; font-style: normal; font-weight: 700; src: url(https://fonts.gstatic.com/s/i.woff2) format('woff2'); unicode-range: U+0000-00FF;} body{background:red}; }`;
    const faces = parseGoogleCss(css, "Inter");
    assert.deepEqual(
      faces.map((f) => [f.subset, f.weight, f.url]),
      [
        ["latin-ext", 400, "https://fonts.gstatic.com/s/inter/v1/latin-ext-400.woff2"],
        ["latin", 400, "https://fonts.gstatic.com/s/inter/v1/latin-400.woff2"],
        ["latin", 700, "https://fonts.gstatic.com/s/i.woff2"],
      ],
    );
  });

  it("fetched once, kept in the data folder, embedded as data: URIs; then read with no network", async () => {
    resetFontMemory();
    const net = fakeFonts();
    const font = await embedFont("Manrope", [400, 700], { fetchImpl: net.impl });
    assert.ok(font);
    assert.equal(font.family, "Manrope");
    assert.equal(net.calls.filter((u) => u.includes("css2")).length, 1);
    assert.equal(net.calls.filter((u) => u.includes("gstatic")).length, 4, "latin + latin-ext at two weights; cyrillic never");
    assert.equal((font.faceCss.match(/@font-face/g) ?? []).length, 4);
    assert.ok(/src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\) format\("woff2"\)/.test(font.faceCss));
    assert.ok(!/https?:/.test(font.faceCss));
    const dir = path.join(reportFontsDir(), "manrope_400-700");
    assert.ok(existsSync(path.join(dir, "faces.json")));
    assert.ok(dir.startsWith(process.env.SEOFY_DATA_DIR!));

    resetFontMemory(); // a new process: the disk has it, the network is down
    const offline = fakeFonts({ fail: true });
    const again = await embedFont("Manrope", [700, 400], { fetchImpl: offline.impl });
    assert.equal(again?.faceCss, font.faceCss);
    assert.equal(offline.calls.length, 0);
  });

  it("a variable family is one file per subset, its rule spanning the weights", async () => {
    resetFontMemory();
    const net = fakeFonts({ variable: true });
    const font = await embedFont("Plus Jakarta Sans", [400, 700], { fetchImpl: net.impl });
    assert.equal(net.calls.filter((u) => u.includes("gstatic")).length, 2);
    assert.equal((font?.faceCss.match(/font-weight:400 700;/g) ?? []).length, 2);
  });

  it("offline with nothing cached: null (the system font), remembered for a minute", async () => {
    resetFontMemory();
    const offline = fakeFonts({ fail: true });
    const t = Date.now();
    assert.equal(await embedFont("Lora", [400], { fetchImpl: offline.impl, now: t }), null);
    assert.equal(await embedFont("Lora", [400], { fetchImpl: offline.impl, now: t + 30_000 }), null);
    assert.equal(offline.calls.length, 1, "the second report does not wait on the network");
    const online = fakeFonts();
    assert.ok(await embedFont("Lora", [400], { fetchImpl: online.impl, now: t + 2 * 60_000 }), "tried again after the window");
  });

  /** A network that takes `ms` and honours an abort the way fetch does. */
  function slowFonts(ms: number) {
    const calls: { url: string; signal: AbortSignal | null }[] = [];
    const impl = ((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, signal: init.signal ?? null });
      return new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => {
          if (url.includes("css2")) {
            const family = decodeURIComponent(/family=([^:&]+)/.exec(url)![1]).replace(/\+/g, " ");
            resolve(new Response(googleCss(family, [400]), { status: 200 }));
          } else resolve(new Response(WOFF2(url), { status: 200 }));
        }, ms);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
        });
      });
    }) as typeof fetch;
    return { impl, calls };
  }

  it("a caller that aborts (a superseded preview, a Stopped report) never poisons the font for anyone else", async () => {
    resetFontMemory();
    const net = slowFonts(60);
    const ctrl = new AbortController();
    const aborted = embedFont("Space Grotesk", [400], { signal: ctrl.signal, fetchImpl: net.impl });
    // The report job, with no signal of its own, asks while the preview's download is in flight.
    const joined = embedFont("Space Grotesk", [400], { fetchImpl: net.impl });
    setTimeout(() => ctrl.abort(), 10);
    assert.equal(await aborted, null, "the aborting caller stops waiting");
    const font = await joined;
    assert.ok(font, "the caller that joined still gets the font");
    assert.equal(font.family, "Space Grotesk");
    assert.ok(net.calls.every((c) => c.signal && c.signal !== ctrl.signal), "the download runs on its own timeout, not a caller's signal");
    assert.equal(net.calls.filter((c) => c.url.includes("css2")).length, 1, "one download for both");
    const later = await embedFont("Space Grotesk", [400], { fetchImpl: fakeFonts({ fail: true }).impl });
    assert.equal(later?.faceCss, font.faceCss, "the next report gets it at once, network or not");
  });

  it("an abort before the download starts, or one a fetch reports, is not remembered as a failure", async () => {
    resetFontMemory();
    const net = slowFonts(5);
    const already = new AbortController();
    already.abort();
    assert.equal(await embedFont("DM Sans", [400], { signal: already.signal, fetchImpl: net.impl }), null);
    assert.equal(net.calls.length, 0, "nothing was asked of the network");
    assert.ok(await embedFont("DM Sans", [400], { fetchImpl: net.impl }), "the next caller downloads it");

    resetFontMemory();
    let first = true;
    const cancelled = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (first) {
        first = false;
        throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
      }
      return fakeFonts().impl(input, init);
    }) as typeof fetch;
    const t = Date.now();
    assert.equal(await embedFont("Lato", [400], { fetchImpl: cancelled, now: t }), null);
    assert.ok(await embedFont("Lato", [400], { fetchImpl: cancelled, now: t + 1000 }), "tried again at once: a cancel is not a miss");
  });

  it("fontFallbackNote: the user is told which font fell back", () => {
    assert.equal(fontFallbackNote([]), null);
    assert.equal(fontFallbackNote(undefined), null);
    assert.match(String(fontFallbackNote(["Space Grotesk"])), /^Space Grotesk could not be downloaded, so this PDF uses the system font\./);
    assert.match(String(fontFallbackNote(["Lora", "Inter", "Lora"])), /^Lora and Inter could not be downloaded, so this PDF uses the system font in their place\./);
  });

  it("an answer that is not a font, or a name that is not a family, embeds nothing", async () => {
    resetFontMemory();
    const html = (async (input: RequestInfo | URL) =>
      String(input).includes("css2") ? new Response(googleCss("Work Sans", [400]), { status: 200 }) : new Response("<html>", { status: 200 })) as typeof fetch;
    assert.equal(await embedFont("Work Sans", [400], { fetchImpl: html }), null);
    assert.equal(existsSync(path.join(reportFontsDir(), "work-sans_400", "faces.json")), false, "a half download is never kept as done");
    const net = fakeFonts();
    assert.equal(await embedFont("Inter; } body {", [400], { fetchImpl: net.impl }), null);
    assert.equal(await embedFont("../../etc", [400], { fetchImpl: net.impl }), null);
    assert.equal(net.calls.length, 0);
  });

  it("resolveReportBrand: a kit font that cannot be had falls back to the system stack and is named", async () => {
    resetFontMemory();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new TypeError("offline");
    }) as typeof fetch;
    try {
      const b = await resolveReportBrand("kit", { kit: { ...emptyKit(), name: "Northwind", headingFont: "playfair-display", bodyFont: "playfair-display", colors: ["#ffff00"] } });
      assert.deepEqual(b.missingFonts, ["Playfair Display"]);
      assert.equal(b.heading.family, null);
      assert.match(b.heading.stack, /^Georgia/);
      assert.equal(b.fontCss, "");
      assert.equal(b.palette.primary, "#ffff00");
      assert.equal(b.palette.onPrimary, "#111827");
      assert.ok(contrast(b.palette.primaryText, "#ffffff") >= 4.5);
      // An empty kit is plain, whatever was asked.
      assert.equal((await resolveReportBrand("kit", { kit: emptyKit() })).source, "plain");
      // "site" with no Brand Voice profile is plain colours too.
      assert.equal((await resolveReportBrand("site", { kit: emptyKit(), site: null })).source, "plain");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

/* ───────────────────────────── store ───────────────────────────── */

describe("kit and logo store (PGlite)", () => {
  after(() => resetFontMemory());

  it("sniffs by bytes, never by name: PNG, JPG, WebP, SVG in; anything else out", () => {
    assert.equal(sniffLogo(PNG), "png");
    assert.equal(sniffLogo(SVG), "svg");
    assert.equal(sniffLogo(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "jpg");
    assert.equal(sniffLogo(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "webp");
    assert.equal(sniffLogo(Buffer.from("<html><svg></svg></html>")), null);
    assert.equal(sniffLogo(Buffer.from("GIF89a")), null);
  });

  it("stages a logo under the data folder, saves the kit with it, reads both back", async () => {
    assert.ok(await pg(), "PGlite starts in the scratch folder");
    const logo = await storeReportLogo(PNG);
    assert.match(logo.file, /^logo-[a-f0-9]{64}\.png$/);
    const abs = path.join(reportBrandDir(), logo.file);
    assert.ok(abs.startsWith(path.join(process.env.SEOFY_DATA_DIR!, "reports-brand")));
    assert.ok(existsSync(abs));
    await assert.rejects(storeReportLogo(Buffer.from("plain text")), (e: unknown) => e instanceof ReportBrandError && e.status === 415);
    await assert.rejects(storeReportLogo(Buffer.alloc(0)), (e: unknown) => e instanceof ReportBrandError && e.code === "empty");
    await assert.rejects(storeReportLogo(Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])), (e: unknown) => e instanceof ReportBrandError && e.status === 413);

    const saved = await saveReportBrandKit({ ...emptyKit(), name: "Northwind Digital", logo, colors: ["#0b5d4b"], bodyFont: "inter" });
    assert.ok(saved.updatedAt);
    assert.equal(saved.logo?.bytes, PNG.length);
    const read = await getReportBrandKit();
    assert.deepEqual(read, saved);
    // The bytes live in the row too: a restored data folder without the file gets it back.
    rmSync(abs);
    const back = await readReportLogo(logo.file);
    assert.ok(back && back.buf.equals(PNG));
    assert.ok(existsSync(abs), "written back to disk");
    // A second save is an update of the same row.
    await saveReportBrandKit({ ...saved, name: "Northwind" });
    const db = (await pg())!;
    const rows = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM report_brand");
    assert.equal(rows.rows[0].n, 1);
    assert.equal((await getReportBrandKit()).name, "Northwind");
  });

  it("a kit may only name a logo that was uploaded; stale staged logos are swept on save", async () => {
    await assert.rejects(
      saveReportBrandKit({ ...emptyKit(), name: "x", logo: { file: `logo-${"b".repeat(64)}.png`, mime: "image/png", bytes: 1 } }),
      (e: unknown) => e instanceof ReportBrandError && e.code === "logo_missing",
    );
    const stale = await storeReportLogo(SVG);
    const staleAbs = path.join(reportBrandDir(), stale.file);
    const old = new Date(Date.now() - 2 * 3600_000);
    utimesSync(staleAbs, old, old);
    const fresh = await storeReportLogo(Buffer.concat([PNG, Buffer.from([0])]));
    await saveReportBrandKit({ ...(await getReportBrandKit()), logo: null });
    assert.equal(existsSync(staleAbs), false, "an old file nothing points at is removed");
    assert.ok(existsSync(path.join(reportBrandDir(), fresh.file)), "a fresh upload (another window mid-save) stays");
    assert.ok(statSync(path.join(reportBrandDir(), "kit.json")).isFile(), "the mirror for a database outage");
  });
});

/* ───────────────────────────── routes ───────────────────────────── */

describe("Settings routes", () => {
  it("logo upload: JSON from this app only; images by their bytes; served sandboxed", async () => {
    const data = `data:image/png;base64,${PNG.toString("base64")}`;
    const plain = await logoRoute.POST(req("POST", "/api/reports/brand/logo", { data }, { "content-type": "text/plain" }));
    assert.equal(plain.status, 403);
    const foreign = await logoRoute.POST(req("POST", "/api/reports/brand/logo", { data }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    assert.equal(foreign.status, 403);
    const html = await logoRoute.POST(req("POST", "/api/reports/brand/logo", { data: Buffer.from("<script>alert(1)</script>").toString("base64") }));
    assert.equal(html.status, 415);
    assert.match(String(((await html.json()) as { message: string }).message), /PNG, JPG, WebP or SVG/);

    const ok = await logoRoute.POST(req("POST", "/api/reports/brand/logo", { data }));
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { logo: { file: string }; url: string };
    assert.equal(body.url, `/api/reports/brand/logo?file=${body.logo.file}`);

    const got = await logoRoute.GET(req("GET", body.url));
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("content-type"), "image/png");
    assert.equal(got.headers.get("x-content-type-options"), "nosniff");
    assert.match(String(got.headers.get("content-security-policy")), /sandbox/);
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(PNG));
    assert.equal((await logoRoute.GET(req("GET", "/api/reports/brand/logo?file=../kit.json"))).status, 400);
    assert.equal((await logoRoute.GET(req("GET", `/api/reports/brand/logo?file=logo-${"c".repeat(64)}.png`))).status, 404);
  });

  it("kit: GET and POST, the saved kit is what the next GET reads", async () => {
    const refused = await brandRoute.POST(req("POST", "/api/reports/brand", { kit: { name: "x" } }, { "content-type": "text/plain" }));
    assert.equal(refused.status, 403);
    const posted = await brandRoute.POST(req("POST", "/api/reports/brand", { kit: { ...emptyKit(), name: "Kelmio SEO", colors: ["#123456"], pageSize: "Letter" } }));
    assert.equal(posted.status, 200);
    const got = (await (await brandRoute.GET()).json()) as { kit: { name: string; pageSize: string }; kitSet: boolean; fonts: unknown[] };
    assert.equal(got.kit.name, "Kelmio SEO");
    assert.equal(got.kit.pageSize, "Letter");
    assert.equal(got.kitSet, true);
    assert.ok(got.fonts.length >= 10);
  });

  it("preview: the real cover, wearing the unsaved form, with nothing that runs or loads", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new TypeError("offline");
    }) as typeof fetch;
    resetFontMemory();
    try {
      const res = await previewRoute.POST(req("POST", "/api/reports/brand/preview", { kit: { ...emptyKit(), name: "Preview </style><script>alert(1)</script>", colors: ["#0b5d4b"], headingFont: "lora", pageSize: "Letter" } }));
      assert.equal(res.status, 200);
      const { html, missingFonts } = (await res.json()) as { html: string; missingFonts: string[] };
      assert.ok(!/<script/i.test(html));
      assert.ok(!html.includes("<main"), "the cover only");
      assert.match(html, /Preview &lt;\/style&gt;&lt;script&gt;/);
      assert.match(html, /@page \{ size: letter;/);
      assert.match(html, /--primary: #0b5d4b;/);
      assert.deepEqual(missingFonts, ["Lora"]);
      assert.equal((await previewRoute.POST(req("POST", "/api/reports/brand/preview", { kit: {} }, { "content-type": "text/plain" }))).status, 403);
    } finally {
      globalThis.fetch = realFetch;
    }
    // Nothing the preview did is left in the data folder but the fonts cache and the brand folder.
    const top = readdirSync(process.env.SEOFY_DATA_DIR!);
    assert.ok(!top.includes("public"));
  });
});
