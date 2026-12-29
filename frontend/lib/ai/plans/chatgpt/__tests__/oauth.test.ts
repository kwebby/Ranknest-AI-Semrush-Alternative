// The sign-in pieces of "Use my ChatGPT plan": PKCE, the
// authorize URL, the request encodings the openai/codex source proves (form for the code, JSON for
// refresh and revoke), the claims read from our own tokens, and the scrubber every plan error path uses.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPlanError } from "../../types";
import { authorizeUrl, exchangeCode, refreshTokens, revokeToken, type FetchLike } from "../oauth";
import { challengeOf, createPkce, createState, safeEqual } from "../pkce";
import { planClaims, planLabel } from "../jwt";
import { scrub } from "../redact";
import { userAgentFor } from "../constants";

const jwt = (payload: object): string =>
  `${[{ alg: "none" }, payload].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".")}.sig`;

function recorder(status: number, body: unknown): { fetch: FetchLike; seen: { url: string; init: RequestInit }[] } {
  const seen: { url: string; init: RequestInit }[] = [];
  return {
    seen,
    fetch: async (url, init) => {
      seen.push({ url, init: init ?? {} });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    },
  };
}

async function codeOf(p: Promise<unknown>): Promise<string | false> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  return isPlanError(err) && err.code;
}

describe("PKCE and state", () => {
  it("matches RFC 7636's S256 example and makes 86-character verifiers", () => {
    assert.equal(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    const p = createPkce();
    assert.match(p.verifier, /^[A-Za-z0-9_-]{86}$/);
    assert.equal(p.challenge, challengeOf(p.verifier));
    assert.match(createState(), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(safeEqual("abc", "abc"), true);
    assert.equal(safeEqual("abc", "abd"), false);
    assert.equal(safeEqual("abc", "abcd"), false);
  });
});

describe("the authorize URL", () => {
  it("names the Codex client, S256, the four scopes with %20, our originator, and the loopback", () => {
    const url = authorizeUrl({ redirectUri: "http://localhost:1455/auth/callback", challenge: "C", state: "S" });
    assert.equal(url.startsWith("https://auth.openai.com/oauth/authorize?response_type=code&"), true);
    assert.ok(url.includes("scope=openid%20profile%20email%20offline_access"));
    assert.ok(!url.includes("+"));
    assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
      response_type: "code",
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
      redirect_uri: "http://localhost:1455/auth/callback",
      scope: "openid profile email offline_access",
      code_challenge: "C",
      code_challenge_method: "S256",
      state: "S",
      id_token_add_organizations: "true",
      codex_cli_simplified_flow: "true",
      originator: "ranknestai",
    });
  });

  it("names RanknestAI honestly in the user-agent, with the real platform", () => {
    assert.equal(userAgentFor("0.4.4", "darwin"), "RanknestAI/0.4.4 (macOS)");
    assert.equal(userAgentFor("0.4.4", "win32"), "RanknestAI/0.4.4 (Windows)");
    assert.equal(userAgentFor("", "linux"), "RanknestAI/0.0.0 (Linux)");
  });
});

describe("token requests", () => {
  it("exchanges the code form-encoded, with redirect: error, to OpenAI only", async () => {
    const r = recorder(200, { access_token: "a", refresh_token: "r", id_token: "i", expires_in: 3600 });
    const reply = await exchangeCode(r.fetch, { code: "c 1", redirectUri: "http://localhost:1455/auth/callback", verifier: "v" });
    assert.deepEqual(reply, { accessToken: "a", refreshToken: "r", idToken: "i", expiresIn: 3600 });
    assert.equal(r.seen[0].url, "https://auth.openai.com/oauth/token");
    assert.equal(r.seen[0].init.redirect, "error");
    assert.equal((r.seen[0].init.headers as Record<string, string>)["content-type"], "application/x-www-form-urlencoded");
    assert.equal(
      String(r.seen[0].init.body),
      "grant_type=authorization_code&client_id=app_EMoamEEZ73f0CkXaXp7hrann&code=c%201&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&code_verifier=v",
    );
  });

  it("refreshes JSON-encoded; a permanent refusal is signed-out-by-provider, a 5xx is busy", async () => {
    const ok = recorder(200, { access_token: "a2" });
    assert.deepEqual(await refreshTokens(ok.fetch, "r1"), { accessToken: "a2", refreshToken: null, idToken: null, expiresIn: null });
    assert.deepEqual(JSON.parse(String(ok.seen[0].init.body)), {
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
      grant_type: "refresh_token",
      refresh_token: "r1",
    });
    for (const [status, body] of [
      [400, { error: "invalid_grant" }],
      [401, { error: "x" }],
      [400, { error: { code: "refresh_token_reused" } }],
    ] as const) {
      assert.equal(await codeOf(refreshTokens(recorder(status, body).fetch, "r")), "signed-out-by-provider");
    }
    assert.equal(await codeOf(refreshTokens(recorder(503, "down").fetch, "r")), "busy");
  });

  it("revokes the refresh token with the client id, the access token without; never throws", async () => {
    const r = recorder(200, {});
    assert.equal(await revokeToken(r.fetch, "rt", "refresh_token"), true);
    assert.deepEqual(JSON.parse(String(r.seen[0].init.body)), {
      token: "rt",
      token_type_hint: "refresh_token",
      client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
    });
    assert.equal(await revokeToken(r.fetch, "at", "access_token"), true);
    assert.deepEqual(JSON.parse(String(r.seen[1].init.body)), { token: "at", token_type_hint: "access_token" });
    const down: FetchLike = async () => {
      throw new TypeError("fetch failed");
    };
    assert.equal(await revokeToken(down, "rt", "refresh_token"), false);
  });
});

describe("claims of our own tokens", () => {
  it("reads email, account and plan from the ID token and exp from the access token", () => {
    const claims = planClaims(
      jwt({ email: "a@b.c", "https://api.openai.com/auth": { chatgpt_account_id: "acct", chatgpt_plan_type: "pro" } }),
      jwt({ exp: 2_000_000_000 }),
    );
    assert.deepEqual(claims, { email: "a@b.c", accountId: "acct", planType: "pro", expiresAt: "2033-05-18T03:33:20.000Z" });
    assert.deepEqual(planClaims("not-a-jwt", null), { email: null, accountId: null, planType: null, expiresAt: null });
    assert.equal(planLabel("plus"), "Plus");
    assert.equal(planLabel("self_serve_business"), "Self Serve Business");
  });
});

describe("the scrubber", () => {
  it("masks tokens, bearer headers, keys and secret-named fields, and cuts to 200 characters", () => {
    const text = `failed: Bearer abc.def {"access_token":"xyz123","refresh_token":"r"} ${jwt({ a: 1 })} ${["sk", "or", "v1", "0123456789"].join("-")} ?code=c0de&state=s7 5f3a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e`;
    const out = scrub(text);
    for (const secret of ["abc.def", "xyz123", '"r"', "sk-or", "c0de", "s7", "5f3a9b0c", "eyJ"]) assert.ok(!out.includes(secret), secret);
    assert.ok(out.includes("failed"));
    assert.ok(scrub("x".repeat(500)).length <= 200);
    assert.equal(scrub("organization_spend_limit_exceeded"), "organization_spend_limit_exceeded");
    assert.equal(scrub("the value is hunter22 here", 200, ["hunter22"]), "the value is [redacted] here");
  });
});
