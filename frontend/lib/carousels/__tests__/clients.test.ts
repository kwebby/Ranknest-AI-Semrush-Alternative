// The two image clients, as X Master (app/api/x/image) and AI Flow (lib/flow/postImage) use them: one
// call that pays for the images, saves them, and answers with their addresses. Carousels and Thumb AI
// use a part of each client that doesn't save (lib/ai/paid-images), and that must never change this.
//
// "as they always have" also passes on the clients from before that part was split off. To check, use
// SWAPS with `with` and those two files. Nothing is sent: `fetch` and its time limits are made up here.
// `node lib/carousels/__tests__/run.mjs clients`.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { useProvider } from "./provider";

const openai = await import("../../ai/image");
const openrouter = await import("../../ai/image-openrouter");
const { saveCarouselFile } = await import("../files");
const { chargeOf } = await import("../../ai/image-charge");
// Loaded first: when two images need it at once, the test loader gives the second one half of it.
await import("../../thumbs/files");

const data = process.env.SEOFY_DATA_DIR!;
const PNG = Buffer.from("a picture").toString("base64");

interface Request {
  url: string;
  method?: string;
  headers?: unknown;
  body: unknown;
  limit: number | undefined;
}
let requests: Request[] = [];
let answer: (url: string, n: number) => Response | Promise<Response> = () => Response.json({});

const read = async (body: unknown): Promise<unknown> => {
  if (!(body instanceof FormData)) return typeof body === "string" ? JSON.parse(body) : null;
  const parts: unknown[] = [];
  for (const [name, value] of body.entries()) parts.push([name, value instanceof Blob ? [(value as File).name, value.type, await value.text()] : value]);
  return parts;
};

function suite(name: string, tests: () => void): void {
  describe(name, () => {
    useProvider();
    let guard: typeof fetch;
    const realTimeout = AbortSignal.timeout;
    const limits = new WeakMap<AbortSignal, number>();
    before(() => {
      guard = globalThis.fetch;
    });
    beforeEach(() => {
      requests = [];
      AbortSignal.timeout = (ms) => {
        const { signal } = new AbortController();
        limits.set(signal, ms);
        return signal;
      };
      globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
        // The Brain's own requests aren't the clients'.
        if (String(input).includes("/embeddings")) return new Response("no network in tests", { status: 503 });
        requests.push({ url: String(input), method: init.method, headers: init.headers, body: await read(init.body), limit: init.signal ? limits.get(init.signal) : undefined });
        return answer(String(input), requests.length);
      }) as typeof fetch;
    });
    afterEach(() => {
      AbortSignal.timeout = realTimeout;
      globalThis.fetch = guard;
    });
    after(() => {
      globalThis.fetch = guard;
    });
    tests();
  });
}

const fileOf = (url: string) => {
  const name = decodeURIComponent(url.split("name=")[1]);
  return path.join(data, url.startsWith("/api/carousels/img") ? "carousel-images" : "thumb-files", name);
};
const failure = (run: Promise<unknown>) =>
  run.then(
    () => assert.fail("it should have failed"),
    (err: Error) => err,
  );

suite("X Master and AI Flow use the image clients as they always have", () => {
  it("OpenAI, with no references", async () => {
    answer = () => Response.json({ data: [{ b64_json: PNG }, { b64_json: PNG }] });
    const { urls } = await openai.generateImages({ prompt: "A tent", size: "1024x1280", n: 2, store: "thumb", quality: "high" });
    assert.deepEqual(requests, [
      {
        url: "https://api.openai.com/v1/images/generations",
        method: "POST",
        headers: { Authorization: "Bearer made-up-openai-key", "Content-Type": "application/json" },
        body: { model: "gpt-image-2", prompt: "A tent", size: "1024x1280", quality: "high", n: 2, output_format: "png" },
        limit: 240_000,
      },
    ]);
    assert.equal(urls.length, 2);
    for (const url of urls) {
      assert.match(url, /^\/api\/thumbs\/file\?name=generated%2F[0-9a-f-]{36}\.png$/);
      assert.equal(fs.readFileSync(fileOf(url), "utf8"), "a picture");
    }
    const { url } = await openai.generateImage({ prompt: "A tent", size: "1024x1024" });
    assert.match(url, /^\/api\/carousels\/img\?name=[0-9a-f-]{36}\.png$/);
    assert.equal(fs.readFileSync(fileOf(url), "utf8"), "a picture");
    assert.deepEqual([(requests[1].body as { quality: string; n: number }).quality, (requests[1].body as { n: number }).n], ["medium", 1]);
  });

  it("OpenAI, with references, and when none of them loads", async () => {
    answer = () => Response.json({ data: [{ b64_json: PNG }] });
    const { url: photo } = await saveCarouselFile(Buffer.from("a photo"), { fileName: "photo.jpg" });
    const opts = { prompt: "A tent", size: "1024x1024", quality: "low" as const };
    await openai.generateImages({ ...opts, references: [photo, "/not-there.png", "", photo] });
    assert.deepEqual(requests, [
      {
        url: "https://api.openai.com/v1/images/edits",
        method: "POST",
        headers: { Authorization: "Bearer made-up-openai-key" },
        body: [
          ["model", "gpt-image-2"],
          ["prompt", "A tent"],
          ["size", "1024x1024"],
          ["quality", "low"],
          ["n", "1"],
          ["output_format", "png"],
          ["image[]", ["ref-0.png", "image/jpeg", "a photo"]],
          ["image[]", ["ref-1.png", "image/jpeg", "a photo"]],
        ],
        limit: 240_000,
      },
    ]);
    await openai.generateImages({ ...opts, references: ["/not-there.png"] });
    assert.equal(requests[1].url, "https://api.openai.com/v1/images/generations");
  });

  it("OpenRouter, with every setting and a reference", async () => {
    answer = () => Response.json({ data: [{ b64_json: PNG, media_type: "image/webp" }] });
    const { url: photo } = await saveCarouselFile(Buffer.from("a photo"), { fileName: "photo.png" });
    const { urls } = await openrouter.generateOpenRouterImages({
      model: "made-up/painter",
      prompt: "A tent",
      references: [photo, photo, photo],
      aspectRatio: "16:9",
      n: 1,
      maxReferences: 2,
      quality: "high",
      resolution: "2K",
      outputFormat: "webp",
    });
    const reference = { type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from("a photo").toString("base64")}` } };
    assert.deepEqual(requests, [
      {
        url: "https://openrouter.ai/api/v1/images",
        method: "POST",
        headers: { Authorization: "Bearer made-up-openrouter-key", "Content-Type": "application/json", "X-Title": "RanknestAI" },
        body: {
          model: "made-up/painter",
          prompt: "A tent",
          n: 1,
          aspect_ratio: "16:9",
          quality: "high",
          resolution: "2K",
          output_format: "webp",
          input_references: [reference, reference],
        },
        limit: 300_000,
      },
    ]);
    assert.match(urls[0], /^\/api\/thumbs\/file\?name=generated%2F[0-9a-f-]{36}\.webp$/);
    assert.equal(fs.readFileSync(fileOf(urls[0]), "utf8"), "a picture");
  });

  it("OpenRouter images that come as links: each is downloaded once, and one that fails is left out", async () => {
    answer = (url) => {
      if (url.includes("openrouter.ai")) return Response.json({ data: [{ url: "https://files.example.com/1" }, { b64_json: PNG }, { url: "https://files.example.com/2", media_type: "image/jpeg" }, {}] });
      return url.endsWith("/1") ? new Response("gone", { status: 404 }) : new Response("linked", { headers: { "content-type": "image/svg+xml" } });
    };
    const { urls } = await openrouter.generateOpenRouterImages({ model: "made-up/painter", prompt: "A tent" });
    assert.deepEqual(requests.slice(1).map((r) => [r.url, r.method, r.headers, r.limit]), [
      ["https://files.example.com/1", undefined, undefined, 60_000],
      ["https://files.example.com/2", undefined, undefined, 60_000],
    ]);
    assert.deepEqual(urls.map((u) => [u.split(".").pop(), fs.readFileSync(fileOf(u), "utf8")]), [["png", "a picture"], ["svg", "linked"]]);

    answer = (url) => (url.includes("openrouter.ai") ? Response.json({ data: [{ url: "https://files.example.com/1" }] }) : Promise.reject(new Error("down")));
    const err = await failure(openrouter.generateOpenRouterImages({ model: "made-up/painter", prompt: "A tent" }));
    assert.equal(err.message, "openrouter: no usable image returned");
  });

  it("errors: the same messages, types and errors passed on", async () => {
    const byOpenAI = () => failure(openai.generateImages({ prompt: "A tent", size: "1024x1024" }));
    const byOpenRouter = () => failure(openrouter.generateOpenRouterImages({ model: "made-up/painter", prompt: "A tent" }));
    const says = (status: number, message: string) => () => Response.json({ error: { message, code: "a_code" } }, { status });

    answer = says(400, "Not allowed");
    assert.equal((await byOpenAI()).message, "OpenAI gpt-image-2 — HTTP 400 at /images/generations: Not allowed (code: a_code)");
    assert.equal((await byOpenRouter()).message, "OpenRouter made-up/painter — HTTP 400: Not allowed");
    for (const [status, hint] of [
      [401, " — your OpenRouter API key is invalid or expired. Replace it in Settings."],
      [402, " — your OpenRouter account is out of credit."],
      [429, " — rate limited by OpenRouter; try again shortly."],
    ] as const) {
      answer = says(status, "No");
      assert.equal((await byOpenRouter()).message, `OpenRouter made-up/painter — HTTP ${status}: No${hint}`);
    }
    answer = () => new Response("a page, not JSON", { status: 500 });
    assert.equal((await byOpenAI()).message, "OpenAI gpt-image-2 — HTTP 500 at /images/generations: a page, not JSON");

    answer = () => Response.json({ data: [] });
    assert.deepEqual([(await byOpenAI()).message, (await byOpenRouter()).message], ["gpt-image-2: no image data", "openrouter: no image data"]);
    answer = () => Response.json({ error: { message: "x".repeat(300) } });
    assert.equal((await byOpenRouter()).message, `openrouter: ${"x".repeat(200)}`);

    const dropped = new TypeError("fetch failed");
    answer = () => Promise.reject(dropped);
    const passed = await byOpenAI();
    assert.equal(passed, dropped, "the error itself, not a copy");
    assert.deepEqual([Object.keys(passed), Object.getOwnPropertySymbols(passed)], [[], []], "with nothing added to it");
    assert.equal(await byOpenRouter(), dropped);

    const keys = { openai: process.env.OPENAI_API_KEY, openrouter: process.env.OPENROUTER_API_KEY };
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    requests = [];
    assert.equal((await byOpenAI()).message, "openai_key_missing");
    assert.match((await byOpenRouter()).message, /^No OpenRouter API key set\. Add OPENROUTER_API_KEY in Settings/);
    assert.deepEqual(requests, []);
    Object.assign(process.env, { OPENAI_API_KEY: keys.openai, OPENROUTER_API_KEY: keys.openrouter });
  });
});

suite("the clients also note whether an error was charged for", () => {
  const charge = async (run: Promise<unknown>) => chargeOf(await failure(run));

  it("without sending anything, for a refusal, and for anything after the image came back", async () => {
    const opts = { prompt: "A tent", size: "1024x1024" };
    answer = () => Response.json({ error: { message: "No" } }, { status: 401 });
    assert.equal(await charge(openai.requestImages(opts)), "no");
    const refuse = new Error("not now");
    requests = [];
    assert.equal(await failure(openai.requestImages(opts, () => { throw refuse; })), refuse);
    assert.deepEqual([chargeOf(refuse), requests], ["no", []]);

    answer = () => new Response("not JSON");
    assert.equal(await charge(openai.requestImages(opts)), "unknown");
    // After a redirect, the first address may already have done the work.
    answer = () => Object.defineProperty(new Response("no", { status: 401 }), "redirected", { value: true });
    assert.deepEqual([await charge(openai.requestImages(opts)), await charge(openrouter.requestOpenRouterImages({ model: "m", prompt: "p" }))], ["unknown", "unknown"]);

    answer = () => Response.json({ data: [{ b64_json: PNG }] });
    const dir = path.join(data, "carousel-images");
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o500);
    try {
      assert.equal(await charge(openai.generateImages(opts)), "yes");
    } finally {
      fs.chmodSync(dir, 0o700);
    }
  });

  it("`beforeSend` runs once, just before the request, even when no reference loads", async () => {
    answer = () => Response.json({ data: [{ b64_json: PNG }] });
    const order: string[] = [];
    const images = await openai.requestImages({ prompt: "A tent", size: "1024x1024", references: ["/not-there.png"] }, () => void order.push(`before ${requests.length}`));
    assert.deepEqual([order, requests.length, images.map(String)], [["before 0"], 1, ["a picture"]]);
    await assert.rejects(openai.saveCarouselImage(Buffer.from("x"), "../x"), /not an image id/);
  });
});

// AI Flow passes who an image is for (lib/ai/paid-images payOnce): one that's lost or interrupted on the
// way isn't paid for twice. Paid calls are counted first, so a wrong count fails rather than cancels.
const { PaidRefused } = await import("../../ai/paid-images");
const { randomUUID } = await import("node:crypto");
suite("AI Flow's images, with records: a lost or interrupted one isn't paid for twice", () => {
  const paidCalls = () => requests.filter((r) => /api\.openai\.com|openrouter\.ai/.test(r.url)).length;
  const post = () => ({ owner: { tool: "flow" as const, id: randomUUID(), slide: "post-1" }, site: "example.com", label: "an AI Flow post" });
  const opts = { prompt: "A tent", size: "1024x1536", n: 1, store: "thumb" as const, quality: "medium" as const };
  const refused = async (run: Promise<unknown>) => {
    const err = await failure(run);
    assert.ok(err instanceof PaidRefused, `not a PaidRefused: ${err.message}`);
    return err as InstanceType<typeof PaidRefused>;
  };

  it("an image that couldn't be saved is kept, and saved again for free", async () => {
    const paid = post();
    answer = () => Response.json({ data: [{ b64_json: PNG }] });
    const dir = path.join(data, "thumb-files", "generated");
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o500);
    let first: Error;
    try {
      first = await failure(openai.generateImages(opts, paid));
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    const { urls } = await openai.generateImages(opts, paid);
    assert.equal(paidCalls(), 1);
    assert.equal((first as InstanceType<typeof PaidRefused>).code, "cannot_keep");
    assert.match(first.message, /made and paid for.*kept, so trying again saves it for free/);
    assert.equal(fs.readFileSync(fileOf(urls[0]), "utf8"), "a picture");
    // Saved: it isn't kept any more, so the next one is paid for.
    await openai.generateImages(opts, paid);
    assert.equal(paidCalls(), 2);
  });

  it("one that may have been charged for is asked about, and paid for again only after a yes", async () => {
    const paid = post();
    answer = () => Promise.reject(new Error("socket hang up"));
    const lost = await refused(openai.generateImages(opts, paid));
    answer = () => Response.json({ data: [{ b64_json: PNG }] });
    const asked = await refused(openai.generateImages({ ...opts, prompt: "Another tent" }, paid));
    assert.equal(paidCalls(), 1);
    assert.deepEqual([lost.code, lost.started, asked.code, asked.token], ["maybe_charged", true, "maybe_charged", lost.token]);
    assert.match(lost.message, /can't tell whether the provider charged for it/);
    const { urls } = await openai.generateImages(opts, { ...paid, tryAgain: lost.token });
    assert.equal(paidCalls(), 2);
    assert.equal(fs.readFileSync(fileOf(urls[0]), "utf8"), "a picture");
  });

  it("the same request twice at once is paid for once, and both get the image", async () => {
    const paid = post();
    answer = () => Response.json({ data: [{ b64_json: PNG }] });
    const [a, b] = await Promise.all([openai.generateImages(opts, paid), openai.generateImages(opts, paid)]);
    assert.equal(paidCalls(), 1);
    assert.deepEqual(a.urls, b.urls);
  });

  it("OpenRouter: an image whose link couldn't be downloaded is kept, and downloaded again for free", async () => {
    const paid = post();
    const or = { model: "made-up/painter", prompt: "A tent", aspectRatio: "4:5", n: 1 };
    let up = false;
    answer = (url) => (url.includes("openrouter.ai") ? Response.json({ data: [{ url: "https://files.example.com/1" }] }) : up ? new Response("linked", { headers: { "content-type": "image/webp" } }) : new Response("busy", { status: 503 }));
    const first = await refused(openrouter.generateOpenRouterImages(or, paid));
    up = true;
    const { urls } = await openrouter.generateOpenRouterImages(or, paid);
    assert.equal(paidCalls(), 1);
    assert.equal(first.code, "image_not_downloaded");
    assert.deepEqual([urls[0].split(".").pop(), fs.readFileSync(fileOf(urls[0]), "utf8")], ["webp", "linked"]);
  });

  it("without `paid`, nothing is kept or refused: X Master and AI Flow as they are now", async () => {
    answer = () => Promise.reject(new Error("socket hang up"));
    await failure(openai.generateImages(opts));
    answer = () => Response.json({ data: [{ b64_json: PNG }] });
    await openai.generateImages(opts);
    assert.equal(paidCalls(), 2);
    assert.equal(fs.existsSync(path.join(data, "paid-images")) && fs.readdirSync(path.join(data, "paid-images")).some((n) => !n.startsWith("flow-")), false);
  });
});
