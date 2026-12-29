/**
 * A local stand-in for OpenAI's sign-in host and the ChatGPT (Codex) backend, so no test ever opens a
 * real sign-in, holds a real token or spends a plan's usage. One `http` server on
 * 127.0.0.1 serves both hosts under two prefixes:
 *
 *   /auth/*   = https://auth.openai.com
 *     GET  /auth/oauth/authorize                  auto-approves: 302 to redirect_uri?code&state, after
 *                                                 checking client id, response_type, PKCE S256, the four
 *                                                 scopes encoded with %20 (never '+'), a loopback
 *                                                 redirect_uri and a state
 *     POST /auth/oauth/token                      authorization_code (FORM-encoded: the code once, its
 *                                                 redirect_uri, sha256(verifier) = the challenge) and
 *                                                 refresh_token (JSON-encoded, rotating: a reused refresh
 *                                                 token → 400 refresh_token_reused)
 *     POST /auth/oauth/revoke                     JSON {token, token_type_hint, client_id?}
 *     POST /auth/api/accounts/deviceauth/usercode JSON {client_id} → {device_auth_id, user_code,
 *                                                 interval: "<seconds>" (a string, as OpenAI sends it)}
 *     POST /auth/api/accounts/deviceauth/token    403 until approveDevice(), then {authorization_code,
 *                                                 code_challenge, code_verifier}
 *   /codex/*  = https://chatgpt.com/backend-api/codex
 *     GET  /codex/models?client_version=x.y.z     {models:[…]} (Codex's list shape, minus the models whose
 *                                                 minimal_client_version is above x.y.z)
 *     POST /codex/responses                       the Responses API over SSE
 *   anything else                                 HTTP 500 naming it, so drift fails loudly
 *
 * NEW (function tools, RanknestAI): /codex/responses also
 *   - validates `tools` in the flat Responses shape ({type:"function", name, parameters, strict}; a
 *     chat-completions `function:{…}` wrapper is a 400), `tool_choice` (auto/none/required or
 *     {type:"function", name} naming a sent tool), and the tool history of `input`: no item `id`s
 *     (store:false), every `function_call_output` answers an earlier `function_call` with the same
 *     `call_id`, and every `function_call` has its output — the 400s the real API gives
 *   - streams function calls: `enqueue('responses', { toolCalls: [{ name, arguments }] })` sends
 *     output_item.added → function_call_arguments.delta (8-character pieces) → …arguments.done →
 *     output_item.done per call, then response.completed with the calls in `output`;
 *     `{ toolCalls, whole: true }` sends them only inside response.completed (no deltas)
 *   - `{ reasoning: 'text' }` streams reasoning_summary_text deltas first; `{ failAfter: n, failed }` and
 *     `{ cutAfter: n }` break a stream after n text deltas (a failure event / a dropped connection)
 *   - `rejectParallelToolCalls: true` answers 400 naming parallel_tool_calls when it is true
 *
 * `enqueue('responses', answer)` scripts one reply: { status, body }, { usageLimit: { resetsInSeconds } },
 * { modelNotFound: true }, { incomplete: 'max_output_tokens', content }, { failed: { code, message } },
 * { slowMs, content }, { content }, plus the tool shapes above. Otherwise `reply(body)` when given, else
 * '{"ok":true}' for a JSON format and 'OK' otherwise.
 *
 * SECRETS: every token, code, verifier and device id this mock issues carries MARKER, and `issued()`
 * lists them all, so a scan can prove none landed in a log, a message or a status.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";

// Built, not written out, so a grep for the marker finds only what leaked, not this line.
export const MARKER = ["e2e", "SECRET"].join("");
export const AUTH_HOST = "https://auth.openai.com";
export const CODEX_HOST = "https://chatgpt.com/backend-api/codex";
export const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const DEVICE_REDIRECT_URI = `${AUTH_HOST}/deviceauth/callback`;
const SCOPE_RAW = "scope=openid%20profile%20email%20offline_access";

/**
 * The list /codex/models answers (Codex's shape; one hidden entry is filtered by clients). Each entry
 * names the oldest client it is offered to, and the mock drops the ones newer than the request's
 * `client_version`, as the backend does — so a client that sends a low version (the app's own)
 * gets an empty list here too.
 */
export const MOCK_MODELS = [
  {
    slug: "gpt-6-sol",
    display_name: "GPT-6-Sol",
    description: "Workhorse model for everyday work.",
    visibility: "list",
    priority: 2,
    context_window: 272000,
    input_modalities: ["text", "image"],
    supported_in_api: true,
    minimal_client_version: "0.61.0",
  },
  {
    slug: "gpt-6-astra",
    display_name: "GPT-6-Astra",
    description: "Frontier intelligence.",
    visibility: "list",
    priority: 1,
    context_window: 272000,
    input_modalities: ["text", "image"],
    supported_in_api: true,
    minimal_client_version: "0.98.0",
  },
  {
    slug: "codex-auto-review",
    display_name: "Codex Auto Review",
    visibility: "hide",
    priority: 43,
    context_window: 272000,
    input_modalities: ["text", "image"],
    supported_in_api: true,
    minimal_client_version: "0.40.0",
  },
];

/** "x.y.z" as numbers, for the catalog's version filter (anything unreadable counts as 0.0.0). */
function versionParts(v: unknown): number[] {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(typeof v === "string" ? v.trim() : "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

/** True when a client of version `client` may be offered a model that needs `minimal`. */
export function catalogOffers(client: string, minimal: unknown): boolean {
  if (minimal === undefined) return true;
  const a = versionParts(client);
  const b = versionParts(minimal);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

export interface MockToolCall {
  name: string;
  arguments: string;
}

export interface ResponsesAnswer {
  status?: number;
  body?: unknown;
  usageLimit?: { resetsInSeconds?: number };
  modelNotFound?: boolean;
  incomplete?: string;
  failed?: { code: string; message: string };
  slowMs?: number;
  content?: string;
  toolCalls?: MockToolCall[];
  whole?: boolean;
  reasoning?: string;
  failAfter?: number;
  cutAfter?: number;
}

export interface MockCall {
  method: string;
  path: string;
  query: string[];
  headerNames: string[];
  originator: string | null;
  encoding: string | null;
  fields?: string[];
  grantType?: string;
  body?: any;
}

const b64u = (value: string): string => Buffer.from(value).toString("base64url");
const sha256u = (value: string): string => createHash("sha256").update(value, "ascii").digest("base64url");
const rand = (): string => randomBytes(6).toString("hex");

/** A fake JWT whose signature segment carries the marker. */
export function fakeJwt(payload: object, n: number): string {
  return `${b64u(JSON.stringify({ alg: "none", typ: "JWT" }))}.${b64u(JSON.stringify(payload))}.${MARKER}${n}x${rand()}`;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseBody(text: string, contentType: string | undefined): { encoding: string; fields: any } {
  if ((contentType ?? "").includes("application/x-www-form-urlencoded"))
    return { encoding: "form", fields: Object.fromEntries(new URLSearchParams(text)) };
  if ((contentType ?? "").includes("application/json")) {
    try {
      return { encoding: "json", fields: JSON.parse(text || "{}") };
    } catch {
      return { encoding: "bad-json", fields: {} };
    }
  }
  return { encoding: "unknown", fields: {} };
}

function sseEvent(type: string, data: object): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

/** The 400 the real Responses API gives for a malformed tool setup or tool history, or null. */
export function toolProblems(body: any): string | null {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const names = new Set<string>();
  for (const t of tools) {
    if (t?.type !== "function") return `tools: unsupported type ${String(t?.type)}`;
    if ("function" in t) return "tools[].function is the chat-completions shape; the Responses API wants name/parameters at the top";
    if (typeof t.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(t.name)) return "tools[].name is invalid";
    if (!t.parameters || typeof t.parameters !== "object") return "tools[].parameters must be an object";
    names.add(t.name);
  }
  const choice = body.tool_choice;
  if (choice !== undefined) {
    if (typeof choice === "string") {
      if (!["auto", "none", "required"].includes(choice)) return `tool_choice: unknown value ${choice}`;
    } else if (choice?.type === "function") {
      if ("function" in choice) return "tool_choice.function is the chat-completions shape";
      if (!names.has(choice.name)) return `tool_choice names ${String(choice.name)}, which is not in tools`;
    } else return "tool_choice is invalid";
  }
  const calls = new Map<string, boolean>();
  for (const item of Array.isArray(body.input) ? body.input : []) {
    if (item && "id" in item) return "input items may not carry an id when store is false";
    if (item?.type === "function_call") {
      if (typeof item.call_id !== "string" || !item.call_id) return "function_call.call_id is required";
      if (typeof item.name !== "string" || typeof item.arguments !== "string") return "function_call needs name and arguments";
      calls.set(item.call_id, false);
    } else if (item?.type === "function_call_output") {
      if (!calls.has(item.call_id)) return `No tool call found for function call output with call_id ${String(item.call_id)}.`;
      if (typeof item.output !== "string") return "function_call_output.output must be a string";
      calls.set(item.call_id, true);
    }
  }
  for (const [callId, answered] of calls) if (!answered) return `No tool output found for function call ${callId}.`;
  return null;
}

export interface MockOptions {
  port?: number;
  reply?: ((body: any) => string | Promise<string>) | null;
  accessTtlSeconds?: number;
  deviceInterval?: string;
  deviceEnabled?: boolean;
  email?: string;
  planType?: string;
  accountId?: string;
  models?: typeof MOCK_MODELS;
  rejectMaxOutputTokens?: boolean;
  rejectInstructions?: boolean;
  rejectParallelToolCalls?: boolean;
  log?: (line: string) => void;
}

export async function startMockOpenAi(o: MockOptions = {}) {
  const {
    port = 0,
    reply = null,
    accessTtlSeconds = 3600,
    deviceInterval = "1",
    deviceEnabled = true,
    email = "e2e@example.com",
    planType = "plus",
    accountId = "acct_e2e",
    models = MOCK_MODELS,
    rejectMaxOutputTokens = false,
    rejectInstructions = false,
    rejectParallelToolCalls = false,
    log = () => undefined,
  } = o;
  const calls: MockCall[] = [];
  const queues = new Map<string, any[]>();
  const issued = new Set<string>();
  const codes = new Map<string, { challenge: string; redirectUri: string; used: boolean }>();
  const access = new Map<string, { exp: number; revoked: boolean }>();
  const refresh = new Map<string, { used: boolean; revoked: boolean }>();
  const devices = new Map<string, { userCode: string; approved: boolean; verifier: string; consumed?: boolean }>();
  const revocations: { hint: string | null; withClientId: boolean; encoding: string; known: boolean }[] = [];
  /** The `client_version` of every /codex/models request, in order. */
  const catalogVersions: string[] = [];
  let n = 0;

  const remember = (secret: string): string => {
    issued.add(secret);
    return secret;
  };
  const take = (kind: string): any => {
    const q = queues.get(kind);
    return q && q.length ? q.shift() : null;
  };

  function issueTokens() {
    n++;
    const now = Math.floor(Date.now() / 1000);
    const auth = { chatgpt_account_id: accountId, chatgpt_plan_type: planType, chatgpt_user_id: "user_e2e" };
    const accessToken = remember(fakeJwt({ exp: now + accessTtlSeconds, iat: now, "https://api.openai.com/auth": auth }, n));
    const idToken = remember(fakeJwt({ email, exp: now + 3600, iat: now, "https://api.openai.com/auth": auth }, n));
    const refreshToken = remember(`rt_${MARKER}_${n}_${rand()}`);
    access.set(accessToken, { exp: now + accessTtlSeconds, revoked: false });
    refresh.set(refreshToken, { used: false, revoked: false });
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      id_token: idToken,
      expires_in: accessTtlSeconds,
      token_type: "Bearer",
      scope: "openid profile email offline_access",
    };
  }

  function bearerOk(req: IncomingMessage): boolean {
    const header = String(req.headers.authorization ?? "");
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const entry = access.get(token);
    if (!entry || entry.revoked || entry.exp * 1000 <= Date.now()) return false;
    return req.headers["chatgpt-account-id"] === accountId;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const path = url.pathname;
    const text = req.method === "POST" ? await readBody(req) : "";
    const parsed = parseBody(text, req.headers["content-type"]);
    const call: MockCall = {
      method: req.method ?? "",
      path,
      query: [...url.searchParams.keys()],
      headerNames: Object.keys(req.headers).sort(),
      originator: (req.headers.originator as string | undefined) ?? null,
      encoding: req.method === "POST" ? parsed.encoding : null,
      fields: path.startsWith("/auth/") ? Object.keys(parsed.fields).sort() : undefined,
      grantType: parsed.fields?.grant_type,
      body: path === "/codex/responses" ? parsed.fields : undefined,
    };
    calls.push(call);
    log(`${req.method} ${path}`);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}): void => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const oauthError = (status: number, error: string, description?: string): void =>
      send(status, { error, error_description: description ?? error });

    try {
      // ── The sign-in host ────────────────────────────────────────────────────────────────────
      if (req.method === "GET" && path === "/auth/oauth/authorize") {
        const q = url.searchParams;
        const redirectUri = q.get("redirect_uri") ?? "";
        const problems: string[] = [];
        if (q.get("client_id") !== CLIENT_ID) problems.push("client_id");
        if (q.get("response_type") !== "code") problems.push("response_type");
        if (q.get("code_challenge_method") !== "S256") problems.push("code_challenge_method");
        if (!/^[A-Za-z0-9_-]{43}$/.test(q.get("code_challenge") ?? "")) problems.push("code_challenge");
        if (!q.get("state")) problems.push("state");
        if (!url.search.includes(SCOPE_RAW)) problems.push("scope (must be %20-encoded)");
        if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+\/auth\/callback$/.test(redirectUri)) problems.push("redirect_uri");
        if (problems.length) return oauthError(400, "invalid_request", problems.join(", "));
        const scripted = take("authorize");
        const target = new URL(redirectUri);
        if (scripted?.error) {
          target.searchParams.set("error", scripted.error);
          if (scripted.error_description) target.searchParams.set("error_description", scripted.error_description);
        } else {
          n++;
          const code = remember(`ac_${MARKER}_${n}_${rand()}`);
          codes.set(code, { challenge: q.get("code_challenge") ?? "", redirectUri, used: false });
          target.searchParams.set("code", code);
        }
        target.searchParams.set("state", scripted?.state ?? q.get("state"));
        res.writeHead(302, { location: target.toString() });
        return res.end();
      }

      if (req.method === "POST" && path === "/auth/oauth/token") {
        const f = parsed.fields;
        if (f.grant_type === "authorization_code") {
          const scripted = take("token");
          if (scripted) return send(scripted.status ?? 400, scripted.body ?? { error: "invalid_grant" });
          if (parsed.encoding !== "form") return oauthError(400, "invalid_request", "the code exchange must be form-encoded");
          if (f.client_id !== CLIENT_ID) return oauthError(401, "invalid_client");
          const entry = codes.get(f.code);
          if (!entry || entry.used) return oauthError(400, "invalid_grant", "unknown or used code");
          entry.used = true;
          if (entry.redirectUri !== f.redirect_uri) return oauthError(400, "invalid_grant", "redirect_uri mismatch");
          if (!f.code_verifier || sha256u(f.code_verifier) !== entry.challenge)
            return oauthError(400, "invalid_grant", "PKCE verification failed");
          return send(200, issueTokens());
        }
        if (f.grant_type === "refresh_token") {
          const scripted = take("refresh");
          if (scripted) return send(scripted.status ?? 400, scripted.body ?? { error: "invalid_grant" });
          if (parsed.encoding !== "json") return oauthError(400, "invalid_request", "the refresh must be JSON");
          if (f.client_id !== CLIENT_ID) return oauthError(401, "invalid_client");
          const entry = refresh.get(f.refresh_token);
          if (!entry || entry.revoked) return oauthError(400, "invalid_grant");
          if (entry.used) return send(400, { error: { code: "refresh_token_reused", message: "reused" } });
          entry.used = true;
          return send(200, issueTokens());
        }
        return oauthError(400, "unsupported_grant_type");
      }

      if (req.method === "POST" && path === "/auth/oauth/revoke") {
        const scripted = take("revoke");
        const f = parsed.fields;
        revocations.push({
          hint: f.token_type_hint ?? null,
          withClientId: f.client_id === CLIENT_ID,
          encoding: parsed.encoding,
          known: access.has(f.token) || refresh.has(f.token),
        });
        if (scripted) return send(scripted.status ?? 500, scripted.body ?? { error: "server_error" });
        if (parsed.encoding !== "json") return oauthError(400, "invalid_request");
        const a = access.get(f.token);
        if (a) a.revoked = true;
        const r = refresh.get(f.token);
        if (r) r.revoked = true;
        return send(200, {});
      }

      if (req.method === "POST" && path === "/auth/api/accounts/deviceauth/usercode") {
        if (!deviceEnabled) return send(404, { detail: "Not Found" });
        if (parsed.encoding !== "json" || parsed.fields.client_id !== CLIENT_ID) return oauthError(400, "invalid_request");
        n++;
        const deviceAuthId = remember(`dev_${MARKER}_${n}_${rand()}`);
        const userCode = `E2E${n}-${randomBytes(2).toString("hex").toUpperCase()}`;
        devices.set(deviceAuthId, {
          userCode,
          approved: false,
          verifier: remember(`dv_${MARKER}_${n}_${randomBytes(24).toString("base64url")}`),
        });
        return send(200, { device_auth_id: deviceAuthId, user_code: userCode, interval: deviceInterval });
      }

      if (req.method === "POST" && path === "/auth/api/accounts/deviceauth/token") {
        const f = parsed.fields;
        const device = devices.get(f.device_auth_id);
        if (!device || device.userCode !== f.user_code) return oauthError(400, "invalid_request");
        if (!device.approved) return send(403, { error: { code: "deviceauth_authorization_pending" } });
        if (device.consumed) return oauthError(400, "invalid_grant");
        device.consumed = true;
        n++;
        const code = remember(`ac_${MARKER}_${n}_${rand()}`);
        codes.set(code, { challenge: sha256u(device.verifier), redirectUri: DEVICE_REDIRECT_URI, used: false });
        return send(200, {
          authorization_code: code,
          code_challenge: sha256u(device.verifier),
          code_verifier: device.verifier,
        });
      }

      // ── The Codex backend ──────────────────────────────────────────────────────────────────
      if (req.method === "GET" && path === "/codex/models") {
        if (!bearerOk(req)) return send(401, { detail: "Unauthorized" });
        const client = url.searchParams.get("client_version");
        if (!client) return send(400, { detail: "client_version is required" });
        catalogVersions.push(client);
        return send(200, {
          models: models.filter((m) => catalogOffers(client, (m as { minimal_client_version?: unknown }).minimal_client_version)),
        });
      }

      if (req.method === "POST" && path === "/codex/responses") {
        if (!bearerOk(req)) return send(401, { detail: "Could not validate your token." });
        const body = parsed.fields;
        // Checked before a scripted answer is taken, so the retry without it gets that answer.
        if (rejectParallelToolCalls && body.parallel_tool_calls === true)
          return send(400, { error: { message: "Unsupported value: parallel_tool_calls", param: "parallel_tool_calls" } });
        const scripted: ResponsesAnswer | null = take("responses");
        if (scripted?.status) return send(scripted.status, scripted.body ?? { detail: "scripted" });
        if (scripted?.usageLimit) {
          const inSeconds = scripted.usageLimit.resetsInSeconds ?? 3600;
          return send(429, {
            error: {
              type: "usage_limit_reached",
              message: "The usage limit has been reached",
              plan_type: planType,
              resets_at: Math.floor(Date.now() / 1000) + inSeconds,
              resets_in_seconds: inSeconds,
            },
          });
        }
        if (body.store !== false || body.stream !== true || !Array.isArray(body.input))
          return send(400, { detail: "store must be false, stream must be true, input a list" });
        if ("temperature" in body) return send(400, { detail: "Unsupported parameter: temperature" });
        const known = new Set(models.map((m) => m.slug));
        if (scripted?.modelNotFound || !known.has(body.model))
          return send(400, {
            detail: `The '${body.model}' model is not supported when using Codex with a ChatGPT account.`,
          });
        if (rejectMaxOutputTokens && "max_output_tokens" in body)
          return send(400, { detail: "Unsupported parameter: max_output_tokens" });
        if (rejectInstructions && body.instructions) return send(400, { detail: "Instructions are not valid" });
        const toolProblem = toolProblems(body);
        if (toolProblem) return send(400, { error: { type: "invalid_request_error", message: toolProblem } });

        let content = scripted?.content;
        const toolCalls = scripted?.toolCalls ?? [];
        if (content === undefined && !scripted?.failed && !toolCalls.length) {
          if (reply) content = String(await reply(body));
          else content = body.text?.format ? '{"ok":true}' : "OK";
        }
        content = content ?? "";

        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        const id = `resp_${calls.length}`;
        const head = { id, model: body.model, status: "in_progress" };
        res.write(sseEvent("response.created", { response: head }));
        if (scripted?.slowMs) await new Promise((r) => setTimeout(r, scripted.slowMs));
        if (scripted?.failed && scripted.failAfter === undefined) {
          res.write(sseEvent("response.failed", { response: { ...head, status: "failed", error: scripted.failed } }));
          return res.end();
        }
        let outputIndex = 0;
        if (scripted?.reasoning) {
          res.write(sseEvent("response.output_item.added", { output_index: outputIndex, item: { id: `rs_${id}`, type: "reasoning", summary: [] } }));
          for (const delta of scripted.reasoning.match(/[\s\S]{1,12}/g) ?? [])
            res.write(sseEvent("response.reasoning_summary_text.delta", { item_id: `rs_${id}`, output_index: outputIndex, summary_index: 0, delta }));
          outputIndex++;
        }
        const output: any[] = [];
        if (content) {
          const msgIndex = outputIndex++;
          const msgId = `msg_${id}`;
          res.write(sseEvent("response.output_item.added", { output_index: msgIndex, item: { id: msgId, type: "message", role: "assistant", content: [] } }));
          const chunks = content.match(/[\s\S]{1,40}/g) ?? [];
          let sent = 0;
          for (const delta of chunks) {
            if (!scripted?.whole) res.write(sseEvent("response.output_text.delta", { item_id: msgId, output_index: msgIndex, content_index: 0, delta }));
            sent++;
            if (scripted?.failAfter !== undefined && sent >= scripted.failAfter) {
              res.write(sseEvent("response.failed", { response: { ...head, status: "failed", error: scripted.failed ?? { code: "server_error", message: "boom" } } }));
              return res.end();
            }
            if (scripted?.cutAfter !== undefined && sent >= scripted.cutAfter) {
              // A dropped connection: no terminal event (after what was sent has reached the client).
              await new Promise((r) => setTimeout(r, 30));
              res.destroy();
              return;
            }
          }
          output.push({ id: msgId, type: "message", role: "assistant", content: [{ type: "output_text", text: content }] });
        }
        for (const [i, tc] of toolCalls.entries()) {
          const index = outputIndex++;
          const itemId = `fc_${id}_${i}`;
          const callId = `call_${rand()}_${i}`;
          const item = { id: itemId, type: "function_call", status: "completed", call_id: callId, name: tc.name, arguments: tc.arguments };
          if (!scripted?.whole) {
            res.write(sseEvent("response.output_item.added", { output_index: index, item: { ...item, status: "in_progress", arguments: "" } }));
            for (const delta of tc.arguments.match(/[\s\S]{1,8}/g) ?? [])
              res.write(sseEvent("response.function_call_arguments.delta", { item_id: itemId, output_index: index, delta }));
            res.write(sseEvent("response.function_call_arguments.done", { item_id: itemId, output_index: index, arguments: tc.arguments }));
            res.write(sseEvent("response.output_item.done", { output_index: index, item }));
          }
          output.push(item);
        }
        const outTokens = Math.max(1, Math.ceil((content.length + toolCalls.reduce((s, t) => s + t.arguments.length, 0)) / 4));
        const done = {
          ...head,
          output,
          usage: {
            input_tokens: 120,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: outTokens,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: 120 + outTokens,
          },
        };
        if (scripted?.incomplete)
          res.write(sseEvent("response.incomplete", { response: { ...done, status: "incomplete", incomplete_details: { reason: scripted.incomplete } } }));
        else res.write(sseEvent("response.completed", { response: { ...done, status: "completed" } }));
        return res.end();
      }

      return send(500, { detail: `mock: no route ${req.method} ${path}` });
    } catch (err) {
      return send(500, { detail: `mock error: ${err instanceof Error ? err.message : String(err)}` });
    }
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

  return {
    url: base,
    calls,
    revocations,
    catalogVersions,
    /** Real OpenAI URLs → this mock; anything else unchanged. */
    rewrite(input: string): string {
      const s = String(input);
      if (s === AUTH_HOST || s.startsWith(`${AUTH_HOST}/`)) return `${base}/auth${s.slice(AUTH_HOST.length)}`;
      if (s === CODEX_HOST || s.startsWith(`${CODEX_HOST}/`)) return `${base}/codex${s.slice(CODEX_HOST.length)}`;
      return s;
    },
    enqueue(kind: "responses" | "authorize" | "token" | "refresh" | "revoke", answer: unknown): void {
      if (!queues.has(kind)) queues.set(kind, []);
      queues.get(kind)!.push(answer);
    },
    /** Approves every pending device code (what the person does on OpenAI's page). */
    approveDevice(): number {
      let approved = 0;
      for (const d of devices.values())
        if (!d.approved) {
          d.approved = true;
          approved++;
        }
      return approved;
    },
    /**
     * What the person's browser does with the authorize URL: asks this mock (auto-approve), then follows
     * the redirect to the app's loopback. Returns the loopback's status and page.
     */
    async completeBrowserSignIn(authorizeUrl: string): Promise<{ status: number; html: string }> {
      const first = await fetch(this.rewrite(authorizeUrl), { redirect: "manual" });
      const location = first.headers.get("location");
      if (first.status !== 302 || !location) throw new Error(`mock authorize answered ${first.status}: ${await first.text()}`);
      const page = await fetch(location, { redirect: "manual" });
      return { status: page.status, html: await page.text() };
    },
    /** Every access token so far stops working (the next call gets a 401). */
    expireAccessTokens(): void {
      for (const entry of access.values()) entry.exp = 0;
    },
    /** Every secret string this mock issued (tokens, codes, verifiers, device ids). */
    issued(): string[] {
      return [...issued];
    },
    responses: (): MockCall[] => calls.filter((c) => c.path === "/codex/responses"),
    async close(): Promise<void> {
      server.closeAllConnections?.();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export type MockOpenAi = Awaited<ReturnType<typeof startMockOpenAi>>;
