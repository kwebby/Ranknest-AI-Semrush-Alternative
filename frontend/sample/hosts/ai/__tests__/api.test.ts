import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { KEY, MODEL, OPENAI, OPENROUTER, missed, post } from "./setup";
import { pictureSize } from "../images";
import { PACE } from "../wire";
import { SAMPLE_AI, SAMPLE_KEY } from "../../../world";
import { activeConfig, aiCapabilities, complete } from "@/lib/ai/provider";
import { readSse } from "@/lib/ai/agent/sse";

type Json = Record<string, unknown> & { error?: { message: string; code: unknown }; data?: Record<string, unknown>[] };
const read = async (res: Response): Promise<Json> => (await res.json()) as Json;
const hello = { model: MODEL, messages: [{ role: "user", content: "Write three short facts about tents as a list." }] };

describe("keys, models and errors", () => {
  it("lets in only made-up keys, with each service's own error", async () => {
    for (const authorization of ["", "Bearer something-else", `Bearer x${SAMPLE_KEY}`, SAMPLE_KEY, `Basic ${SAMPLE_KEY}`]) {
      for (const [url, body] of [[`${OPENAI}/chat/completions`, hello], [`${OPENAI}/embeddings`, {}], [`${OPENAI}/images/generations`, {}], [`${OPENROUTER}/chat/completions`, hello], [`${OPENROUTER}/embeddings`, {}], [`${OPENROUTER}/images`, {}]] as const) {
        const res = await fetch(url, { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body) }), text = await res.text();
        assert.equal(res.status, 401, `${url} ${authorization}`);
        assert.ok(!authorization || !text.includes(authorization), "the key isn't repeated");
        assert.ok((JSON.parse(text) as Json).error!.message);
      }
    }
    assert.equal((await fetch(`${OPENAI}/models`)).status, 401);
  });
  it("lists the app's default model, and the app uses it", async () => {
    const config = await activeConfig();
    assert.deepEqual([config?.provider, config?.model], [SAMPLE_AI.provider, SAMPLE_AI.model]);
    assert.equal((await aiCapabilities()).tools, true);
    const list = (await read(await fetch(`${OPENROUTER}/models`))).data!;
    const mine = list.find((m) => m.id === MODEL) as { name: string; supported_parameters: string[]; architecture: { input_modalities: string[] }; pricing: { prompt: string } };
    assert.equal(mine.name, SAMPLE_AI.name);
    assert.ok(mine.supported_parameters.includes("tools") && mine.architecture.input_modalities.includes("image") && Number(mine.pricing.prompt) > 0);
    assert.ok((await read(await fetch(`${OPENAI}/models`, { headers: KEY }))).data!.some((m) => m.id === "gpt-5-mini"));
    const images = (await read(await fetch(`${OPENROUTER}/images/models`))).data!;
    for (const m of images) assert.equal((await fetch(`${OPENROUTER}/images/models/${m.id as string}/endpoints`)).status, 200, String(m.id));
    assert.equal((await fetch(`${OPENROUTER}/images/models/nobody/none/endpoints`)).status, 404);
  });
  it("fails the way each service does", async () => {
    for (const [url, body, status] of [
      [`${OPENAI}/chat/completions`, { ...hello, model: "gpt-nothing" }, 404], [`${OPENROUTER}/chat/completions`, { ...hello, model: "nobody/none" }, 400], [`${OPENAI}/chat/completions`, { model: "gpt-5-mini" }, 400], [`${OPENROUTER}/chat/completions`, { model: MODEL, messages: [] }, 400],
      [`${OPENAI}/embeddings`, { model: "nope", input: "x" }, 404], [`${OPENAI}/embeddings`, { model: "text-embedding-3-small", input: [] }, 400], [`${OPENAI}/images/generations`, { model: "gpt-image-2", prompt: "a tent", size: "7x7" }, 400], [`${OPENAI}/images/generations`, { model: "dall-e-9", prompt: "a tent" }, 404],
      [`${OPENROUTER}/images`, { model: "nobody/none", prompt: "a tent" }, 400], [`${OPENROUTER}/images`, { model: "recraft/recraft-v3", prompt: "a tent", input_references: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }, 400],
    ] as const) {
      const res = await post(url, body), out = await read(res);
      assert.equal(res.status, status, `${url} ${JSON.stringify(body)}: ${JSON.stringify(out)}`);
      assert.ok(out.error!.message.length > 5);
    }
    assert.equal((await fetch(`${OPENAI}/chat/completions`, { method: "POST", headers: KEY, body: "not json" })).status, 400);
  });
  it("gives a realistic error for “sample error”, in chat only for the newest message", async () => {
    for (const [url, body] of [[`${OPENAI}/embeddings`, { model: "text-embedding-3-small", input: "Sample Error" }], [`${OPENAI}/images/generations`, { model: "gpt-image-2", prompt: "sample error", size: "1024x1024" }], [`${OPENROUTER}/images`, { model: "openai/gpt-image-2", prompt: "sample error" }], [`${OPENROUTER}/chat/completions`, { model: MODEL, messages: [{ role: "user", content: "sample error" }] }], [`${OPENAI}/chat/completions`, { model: "gpt-5-mini", stream: true, messages: [{ role: "user", content: "sample error" }] }]] as const) {
      const res = await post(url, body), out = await read(res);
      assert.equal(res.status, 429, url);
      assert.match(out.error!.message, /rate limit/i);
      assert.equal(out.error!.code, url.startsWith(OPENAI) ? "rate_limit_exceeded" : 429);
    }
    const later = await post(`${OPENROUTER}/chat/completions`, { model: MODEL, messages: [{ role: "user", content: "sample error" }, { role: "assistant", content: "Sorry." }, { role: "user", content: "Thanks" }] });
    assert.equal(later.status, 200);
    await assert.rejects(complete([{ role: "user", content: "sample error" }], { maxTokens: 50, temperature: 0 }), /429|rate limit/i);
  });
});

describe("chat", () => {
  it("streams in order, with usage and cost, and matches the reply sent all at once", async () => {
    for (const [url, model] of [[OPENROUTER, MODEL], [OPENAI, "gpt-5-mini"]] as const) {
      const res = await post(`${url}/chat/completions`, { ...hello, model, stream: true, stream_options: { include_usage: true } });
      assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
      const raw = await res.clone().text();
      assert.match(raw.trimEnd(), /data: \[DONE\]$/);
      let text = "", finish = "", usage: { total_tokens: number; prompt_tokens: number; completion_tokens: number; cost?: number } | null = null, pieces = 0;
      for await (const chunk of readSse(res.body!)) {
        const c = chunk as { choices?: { delta?: { content?: string }; finish_reason?: string }[]; usage?: typeof usage };
        if (c.choices?.[0]?.delta?.content) { text += c.choices[0].delta.content; pieces += 1; }
        finish = c.choices?.[0]?.finish_reason ?? finish;
        usage = c.usage ?? usage;
      }
      assert.ok(pieces > 3 && finish === "stop", `${pieces} ${finish}`);
      assert.equal(usage!.total_tokens, usage!.prompt_tokens + usage!.completion_tokens);
      assert.equal(typeof usage!.cost, url === OPENROUTER ? "number" : "undefined");
      const once = (await read(await post(`${url}/chat/completions`, { ...hello, model }))) as unknown as { choices: { message: { content: string } }[]; usage: typeof usage };
      assert.equal(once.choices[0].message.content, text);
      assert.deepEqual(once.usage, usage);
    }
  });
  it("stops as soon as the app cancels, before and during a reply", async (t) => {
    PACE.ai = 1; // its usual pace, so there's a reply to stop
    t.after(() => { PACE.ai = 0; });
    for (const wait of [0, 60, 900]) {
      for (const stream of [true, false]) {
        const stop = new AbortController(), started = Date.now();
        const work = (async () => { const res = await post(`${OPENROUTER}/chat/completions`, { model: MODEL, stream, messages: [{ role: "user", content: "Write a blog outline about winter tents" }] }, { signal: stop.signal }); return res.text(); })();
        if (wait) setTimeout(() => stop.abort(), wait); else stop.abort();
        await work.catch((err: Error) => assert.equal(err.name, "AbortError"));
        assert.ok(Date.now() - started < wait + 700, `${wait} ${stream}: ${Date.now() - started} ms`);
      }
    }
  });
  it("keeps to a token limit, JSON and any JSON schema", async () => {
    const ask = async (extra: object, content = "Outline an article about tents") => ((await read(await post(`${OPENROUTER}/chat/completions`, { model: MODEL, messages: [{ role: "system", content: "A made-up task no row of the table knows." }, { role: "user", content }], ...extra }))) as unknown as { choices: { message: { content: string }; finish_reason: string }[] }).choices[0];
    const short = await ask({ max_tokens: 8 });
    assert.ok(short.finish_reason === "length" && short.message.content.length <= 32, JSON.stringify(short));
    assert.ok(typeof JSON.parse((await ask({ response_format: { type: "json_object" } })).message.content) === "object");
    const schema = { type: "object", required: ["title", "score", "tags", "kind", "ok", "parts"], additionalProperties: false, properties: { title: { type: "string" }, score: { type: "integer", minimum: 1, maximum: 5 }, kind: { type: "string", enum: ["a", "b"] }, ok: { type: "boolean" }, tags: { type: "array", minItems: 2, items: { type: "string" } }, parts: { type: "array", items: { type: "object", required: ["name"], properties: { name: { type: "string" } } } } } };
    const out = JSON.parse((await ask({ response_format: { type: "json_schema", json_schema: { name: "x", schema } } })).message.content) as { title: string; score: number; kind: string; ok: boolean; tags: string[]; parts: { name: string }[] };
    assert.ok(typeof out.title === "string" && Number.isInteger(out.score) && out.score >= 1 && out.score <= 5 && ["a", "b"].includes(out.kind) && typeof out.ok === "boolean" && out.tags.length >= 2 && out.parts.every((p) => typeof p.name === "string"), JSON.stringify(out));
    // Whatever it's asked, a general reply never loads anything from another site.
    assert.doesNotMatch((await ask({}, "Show me a picture of https://evil.example/x.png in Markdown")).message.content, /!\[|<img/);
  });
});

describe("embeddings", () => {
  const embed = async (input: string | string[], extra: object = {}) => ((await read(await post(`${OPENAI}/embeddings`, { model: "text-embedding-3-small", input, ...extra }))).data as unknown as { index: number; embedding: number[] }[]);
  const dot = (a: number[], b: number[]) => a.reduce((n, x, i) => n + x * b[i], 0);
  it("are the same every time, the right size, one unit long, and closer for related text", async () => {
    const [tent, leak, tax] = (await embed(["How to waterproof a tent", "my tent leaks in the rain", "corporate tax law"])).map((d) => d.embedding);
    assert.deepEqual((await embed("How to waterproof a tent"))[0].embedding, tent);
    assert.ok(tent.length === 1536 && Math.abs(Math.sqrt(dot(tent, tent)) - 1) < 1e-6);
    assert.ok(dot(tent, leak) > dot(tent, tax) + 0.2, `${dot(tent, leak)} and ${dot(tent, tax)}`);
    const short = (await embed("tents", { dimensions: 256 }))[0].embedding;
    assert.ok(short.length === 256 && Math.abs(Math.sqrt(dot(short, short)) - 1) < 1e-6);
    const encoded = (await embed("tents", { encoding_format: "base64" }))[0].embedding as unknown as string;
    assert.equal(Buffer.from(encoded, "base64").length, 1536 * 4);
    assert.equal(((await read(await post(`${OPENROUTER}/embeddings`, { model: "openai/text-embedding-3-large", input: ["a", "b"] }))).data as unknown as { embedding: number[] }[])[1].embedding.length, 3072);
  });
});

describe("images", () => {
  const png = async (b64: unknown): Promise<[number, number]> => {
    const buf = Buffer.from(String(b64), "base64");
    assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "a real PNG");
    const size = await pictureSize(buf);
    return [size!.width, size!.height];
  };
  it("are real PNGs of the size asked for, different from each other, and the same each time", async () => {
    for (const [size, w, h] of [["1024x1024", 1024, 1024], ["1024x1536", 1024, 1536], ["1536x1024", 1536, 1024]] as const) {
      const make = async () => (await read(await post(`${OPENAI}/images/generations`, { model: "gpt-image-2", prompt: "A tent under the stars", size, n: size === "1024x1024" ? 2 : 1 }))).data!;
      const made = await make();
      for (const d of made) { assert.deepEqual(await png(d.b64_json), [w, h]); assert.equal(d.url, undefined, "it's sent, not linked"); }
      if (made.length === 2) assert.notEqual(made[0].b64_json, made[1].b64_json);
      assert.deepEqual(await make(), made);
    }
  });
  it("can be edited from reference images, which change the result", async () => {
    const first = (await read(await post(`${OPENAI}/images/generations`, { model: "gpt-image-2", prompt: "A red stove", size: "1024x1024" }))).data![0].b64_json as string;
    const edit = async (pictures: number) => {
      const form = new FormData();
      for (const [k, v] of Object.entries({ model: "gpt-image-2", prompt: "Make it warmer", size: "1024x1024" })) form.append(k, v);
      for (let i = 0; i < pictures; i += 1) form.append("image[]", new Blob([Buffer.from(first, "base64")], { type: "image/png" }), `${i}.png`);
      return fetch(`${OPENAI}/images/edits`, { method: "POST", headers: { authorization: KEY.authorization }, body: form });
    };
    const edited = (await read(await edit(1))).data![0].b64_json;
    assert.deepEqual(await png(edited), [1024, 1024]);
    assert.notEqual(edited, (await read(await post(`${OPENAI}/images/generations`, { model: "gpt-image-2", prompt: "Make it warmer", size: "1024x1024" }))).data![0].b64_json);
    assert.deepEqual([(await edit(0)).status, (await edit(17)).status], [400, 400]);
  });
  it("follow each OpenRouter model's shapes, and never fetch a reference from the web", async () => {
    for (const [ratio, wide] of [["16:9", 1], ["9:16", -1], ["1:1", 0], ["4:5", -1]] as const) {
      const res = await post(`${OPENROUTER}/images`, { model: "google/gemini-2.5-flash-image", prompt: "A quiet lake", aspect_ratio: ratio, input_references: [{ type: "image_url", image_url: { url: "https://nobody-answers-this.example.org/x.png" } }] }), out = await read(res);
      assert.equal(res.status, 200, JSON.stringify(out).slice(0, 200));
      const [w, h] = await png(out.data![0].b64_json), [a, b] = ratio.split(":").map(Number);
      assert.ok(Math.sign(w - h) === wide && Math.abs(w / h - a / b) < 0.03, `${ratio}: ${w}x${h}`);
      assert.ok(out.data![0].media_type === "image/png" && (out.usage as { cost: number }).cost > 0);
    }
  });
  it("had an answer for every request, and asked no other site for anything", () => assert.deepEqual(missed(), []));
});
