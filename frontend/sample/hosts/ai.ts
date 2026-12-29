/**
 * The made-up OpenAI (api.openai.com) and OpenRouter (openrouter.ai): models, chat, embeddings and images.
 * Nothing here is a real AI. Requests with tools go to the agent in ./ai/agent, and every other chat request
 * goes to the task table in ./ai/tasks. Only made-up keys work.
 */
import type { SampleRequest, SampleService } from "../types";
import { SAMPLE_KEY, seeded } from "../world";
import { agentReply, isChat } from "./ai/agent";
import { embedding, sizeOf } from "./ai/embeddings";
import { picture, sizeFor } from "./ai/images";
import { IMAGE_MODELS, imageEndpoints, imageModels, imagePrice, offers, openaiModels, openrouterModels, runsTools, seesPictures } from "./ai/models";
import { answerTask, askOf } from "./ai/tasks";
import { failure, sampleFailure, streamed, tokens, whole, type ChatBody, type Provider } from "./ai/wire";

const signedIn = (req: SampleRequest) => (req.headers.get("authorization") ?? "").startsWith(`Bearer ${SAMPLE_KEY}`);
const noKey = (provider: Provider) => (provider === "openai" ? failure(provider, 401, "Incorrect API key provided. Demo mode only accepts its own made-up key.", "invalid_request_error", "invalid_api_key") : failure(provider, 401, "No auth credentials found"));
const wantsError = (text: string): boolean => /sample error/i.test(text);

async function bodyOf<T>(req: SampleRequest): Promise<T | null> {
  try { const b = await req.json<T>(); return b && typeof b === "object" && !Array.isArray(b) ? b : null; } catch { return null; }
}

async function chat(provider: Provider, req: SampleRequest): Promise<Response> {
  const body = await bodyOf<ChatBody>(req);
  if (!body) return failure(provider, 400, "We could not parse the JSON body of your request.");
  if (!Array.isArray(body.messages) || !body.messages.length) return failure(provider, 400, provider === "openai" ? "Missing required parameter: 'messages'." : "Input must have at least 1 message.", "invalid_request_error", "missing_required_parameter");
  const model = body.model ?? "";
  if (!offers(provider, model)) return provider === "openai" ? failure(provider, 404, `The model \`${model}\` does not exist or you do not have access to it.`, "invalid_request_error", "model_not_found") : failure(provider, 400, `${model} is not a valid model ID`);
  const ask = askOf(body), last = [...body.messages].reverse().find((m) => m.role === "user");
  // Only the newest message counts, so one "sample error" in a chat doesn't break every message after it.
  if (wantsError(askOf({ messages: last ? [last] : [] }).user)) return sampleFailure(provider);
  if (ask.images.length && !seesPictures(model)) return failure(provider, 404, "No endpoints found that support image input");
  if (body.tools?.length && !runsTools(model)) return failure(provider, 404, "No endpoints found that support tool use. Try a different model.");
  const reply = isChat(ask) ? await agentReply(body) : { text: await answerTask(ask) };
  if (body.reasoning && provider === "openrouter") reply.reasoning = "I'll work out what's being asked, use only what I've been given, and keep the answer short and clear.";
  return body.stream ? streamed(provider, body, reply, req.signal) : whole(provider, body, reply, req.signal);
}

async function embeddings(provider: Provider, req: SampleRequest): Promise<Response> {
  const body = await bodyOf<{ model?: string; input?: unknown; dimensions?: number; encoding_format?: string }>(req);
  const model = String(body?.model ?? ""), full = sizeOf(model), input = typeof body?.input === "string" ? [body.input] : body?.input;
  if (!full) return failure(provider, provider === "openai" ? 404 : 400, `The model \`${model}\` does not exist or you do not have access to it.`, "invalid_request_error", "model_not_found");
  if (!Array.isArray(input) || !input.length || input.length > 2048 || !input.every((x): x is string => typeof x === "string" && !!x)) return failure(provider, 400, "'$.input' is invalid. It must be a non-empty string, or a list of up to 2048 of them.");
  if (input.some(wantsError)) return sampleFailure(provider);
  const size = body?.dimensions ?? full;
  if (!Number.isInteger(size) || size < 1 || size > full || (size !== full && !model.includes("-3-"))) return failure(provider, 400, `Invalid value for 'dimensions': ${size}.`);
  const used = input.reduce((n, x) => n + tokens(x), 0);
  const data = input.map((x, index) => { const v = embedding(x, size); return { object: "embedding", index, embedding: body?.encoding_format === "base64" ? Buffer.from(new Float32Array(v).buffer).toString("base64") : v }; });
  return Response.json({ object: "list", data, model, usage: { prompt_tokens: used, total_tokens: used } });
}

/** A picture's bytes from a data: address. Any other address is left out, so nothing is ever downloaded. */
const bytesOf = (url: unknown): Buffer | null => { const m = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(typeof url === "string" ? url : ""); return m ? Buffer.from(m[1], "base64") : null; };
const clamp = (n: unknown): number => Math.max(1, Math.min(10, Math.round(Number(n) || 1)));

async function draw(prompt: string, size: { width: number; height: number }, n: number, references: Buffer[], signal?: AbortSignal | null): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < n; i += 1) {
    signal?.throwIfAborted();
    // Each one is different, but the same request always gives the same pictures.
    out.push((await picture({ prompt, ...size, references, ...(i ? { seed: `${prompt.slice(0, 400)}|${i}` } : {}) })).toString("base64"));
  }
  return out;
}

async function openaiImages(req: SampleRequest, edit: boolean): Promise<Response> {
  let prompt: string, size: string, n: number, model: string;
  const references: Buffer[] = [];
  if (edit) {
    const form = await req.form();
    if (!form) return failure("openai", 400, "Expected a multipart/form-data request.");
    const field = (name: string) => { const v = form.get(name); return typeof v === "string" ? v : ""; };
    [prompt, size, model, n] = [field("prompt"), field("size"), field("model"), clamp(field("n"))];
    for (const [name, v] of form.entries()) if (/^image(\[\])?$/.test(name) && typeof v !== "string") references.push(Buffer.from(await v.arrayBuffer()));
    if (!references.length) return failure("openai", 400, "Missing required parameter: 'image'.", "invalid_request_error", "missing_required_parameter");
    if (references.length > 16) return failure("openai", 400, "Too many images. The maximum is 16.");
  } else {
    const body = await bodyOf<{ prompt?: string; size?: string; n?: number; model?: string }>(req);
    [prompt, size, model, n] = [String(body?.prompt ?? ""), String(body?.size ?? "auto"), String(body?.model ?? ""), clamp(body?.n)];
  }
  if (model !== "gpt-image-2") return failure("openai", 404, `The model \`${model}\` does not exist.`, "invalid_request_error", "model_not_found");
  if (!prompt) return failure("openai", 400, "Missing required parameter: 'prompt'.", "invalid_request_error", "missing_required_parameter");
  if (wantsError(prompt)) return sampleFailure("openai");
  const shape = sizeFor(size || "auto");
  if (!shape) return failure("openai", 400, `Invalid size '${size}'.`, "invalid_request_error", "invalid_value");
  const made = await draw(prompt, shape, n, references, req.signal), read = tokens(prompt) + references.length * 800;
  return Response.json({ created: Math.floor(Date.now() / 1000), output_format: "png", size: `${shape.width}x${shape.height}`, data: made.map((b64_json) => ({ b64_json })), usage: { input_tokens: read, output_tokens: 1500 * n, total_tokens: read + 1500 * n } });
}

async function openrouterImages(req: SampleRequest): Promise<Response> {
  const body = await bodyOf<{ model?: string; prompt?: string; n?: number; aspect_ratio?: string; output_format?: string; quality?: string; resolution?: string; input_references?: { image_url?: { url?: string } }[] }>(req);
  const model = IMAGE_MODELS.find((m) => m.id === body?.model), prompt = String(body?.prompt ?? "");
  if (!model) return failure("openrouter", 400, `${body?.model ?? "This"} is not a valid image model ID`);
  if (!prompt) return failure("openrouter", 400, "A prompt is required");
  if (wantsError(prompt)) return sampleFailure("openrouter");
  const n = clamp(body?.n), references = (body?.input_references ?? []).map((r) => bytesOf(r?.image_url?.url)).filter((b): b is Buffer => !!b);
  // Each model takes only what its listing says, as with the real ones.
  const refuses = (name: string, value: string | undefined, takes: string[] | undefined) => (value && !takes?.includes(value) ? failure("openrouter", 400, `${model.id} does not support ${name} "${value}"`) : null);
  const problem = refuses("aspect_ratio", body?.aspect_ratio, model.ratios) ?? refuses("quality", body?.quality, model.quality) ?? refuses("resolution", body?.resolution, model.resolution) ?? refuses("output_format", body?.output_format, model.formats);
  if (problem) return problem;
  if (n > model.n) return failure("openrouter", 400, `${model.id} makes at most ${model.n} images at a time`);
  if ((body?.input_references?.length ?? 0) > model.references) return failure("openrouter", 400, `${model.id} takes at most ${model.references} reference images`);
  const made = await draw(prompt, sizeFor("", body?.aspect_ratio || "1:1")!, n, references, req.signal);
  // These are always PNG, and media_type says so, because the app reads the type from there.
  return Response.json({ id: `gen-${Math.floor(seeded(prompt) * 1e12)}`, created: Math.floor(Date.now() / 1000), model: model.id, data: made.map((b64_json) => ({ b64_json, media_type: "image/png" })), usage: { cost: Math.round(imagePrice(model.id) * n * 1e6) / 1e6 } });
}

async function handle(provider: Provider, req: SampleRequest): Promise<Response | undefined> {
  const path = req.url.pathname.replace(provider === "openai" ? /^\/v1/ : /^\/api\/v1/, "");
  // OpenRouter's model lists are public. Everything else needs the made-up key.
  if (provider === "openrouter" && req.method === "GET") {
    if (path === "/models") return Response.json(openrouterModels());
    if (path === "/images/models") return Response.json(imageModels());
    const id = /^\/images\/models\/(.+)\/endpoints$/.exec(path)?.[1], found = id ? imageEndpoints(decodeURIComponent(id)) : null;
    if (id) return found ? Response.json(found) : failure(provider, 404, "Model not found");
  }
  if (!signedIn(req)) return noKey(provider);
  if (req.method === "GET") return provider === "openai" && path === "/models" ? Response.json(openaiModels()) : undefined;
  if (req.method !== "POST") return undefined;
  if (path === "/chat/completions") return chat(provider, req);
  if (path === "/embeddings") return embeddings(provider, req);
  if (provider === "openai" && (path === "/images/generations" || path === "/images/edits")) return openaiImages(req, path.endsWith("edits"));
  if (provider === "openrouter" && path === "/images") return openrouterImages(req);
  return undefined;
}

export const services: SampleService[] = [
  { name: "OpenAI", match: (host) => host === "api.openai.com", handle: (req) => handle("openai", req) },
  { name: "OpenRouter", match: (host) => host === "openrouter.ai", handle: (req) => handle("openrouter", req) },
];
