/**
 * Every fixed value of "Use my ChatGPT plan", checked against the openai/codex source (Apache-2.0; facts
 * only, no code copied). The two hosts below are the ONLY places a ChatGPT token is ever sent.
 *
 * RanknestAI differences: the honest client name is `ranknestai`, and the user-agent names the real
 * platform (RanknestAI ships on Windows too). Server-only.
 */

/** OpenAI's sign-in host (authorize, token, revoke, device code). */
export const OPENAI_AUTH_BASE = "https://auth.openai.com";
export const AUTHORIZE_URL = `${OPENAI_AUTH_BASE}/oauth/authorize`;
export const TOKEN_URL = `${OPENAI_AUTH_BASE}/oauth/token`;
export const REVOKE_URL = `${OPENAI_AUTH_BASE}/oauth/revoke`;

/** The short-code sign-in (OpenAI's own device flow, not RFC 8628's shape). */
export const DEVICE_USERCODE_URL = `${OPENAI_AUTH_BASE}/api/accounts/deviceauth/usercode`;
export const DEVICE_TOKEN_URL = `${OPENAI_AUTH_BASE}/api/accounts/deviceauth/token`;
/** The page where the person types the code. */
export const DEVICE_VERIFICATION_URL = `${OPENAI_AUTH_BASE}/codex/device`;
/** The redirect URI the device flow's code is exchanged with. */
export const DEVICE_REDIRECT_URI = `${OPENAI_AUTH_BASE}/deviceauth/callback`;

/**
 * The public Codex client (a native app: no secret). OpenAI's sign-in page may therefore name Codex, and
 * Settings says so. We never claim to be Codex anywhere else: see ORIGINATOR.
 */
export const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
/** Sent with %20 between scopes (OpenAI's page rejects '+'). */
export const SCOPES = "openid profile email offline_access";

/** The loopback callback: 1455, then the fallback port OpenAI's redirect allow-list also names. */
export const CALLBACK_PORTS: readonly number[] = [1455, 1457];
export const CALLBACK_PATH = "/auth/callback";
export function redirectUriFor(port: number): string {
  return `http://localhost:${port}${CALLBACK_PATH}`;
}

/** The ChatGPT backend the Codex app talks to (Responses API over SSE). */
export const CODEX_BASE = "https://chatgpt.com/backend-api/codex";
export const RESPONSES_URL = `${CODEX_BASE}/responses`;
export const MODELS_URL = `${CODEX_BASE}/models`;

/**
 * The `client_version` the model list is asked with. The backend compares it with each model's
 * `minimal_client_version` and leaves out every model that needs a newer client, so RanknestAI's own
 * version would hide current models and the plan default would fall back to the built-in list.
 * A fixed high value asks for the whole catalog, as Zed's ChatGPT-plan client does ("0.999.0"). The
 * app's real version still goes in the user-agent.
 */
export const MODEL_CATALOG_CLIENT_VERSION = "0.999.0";

/** Honest client name: never Codex's own `codex_cli_rs`. */
export const ORIGINATOR = "ranknestai";

const PLATFORM_NAMES: Record<string, string> = { darwin: "macOS", win32: "Windows", linux: "Linux" };

export function platformName(platform: string = process.platform): string {
  return PLATFORM_NAMES[platform] ?? platform;
}

export function userAgentFor(appVersion: string, platform: string = process.platform): string {
  return `RanknestAI/${appVersion || "0.0.0"} (${platformName(platform)})`;
}

/** Hosts an Authorization header or a token body may go to. Anything else is refused. */
export const OPENAI_HOSTS: readonly string[] = [OPENAI_AUTH_BASE, CODEX_BASE];

export function isOpenAiUrl(url: string): boolean {
  return OPENAI_HOSTS.some((base) => url === base || url.startsWith(`${base}/`));
}

/* ── Timing ─────────────────────────────────────────────────────────────────────────────────── */

export const TOKEN_TIMEOUT_MS = 30_000;
export const REVOKE_TIMEOUT_MS = 10_000;
export const MODELS_TIMEOUT_MS = 20_000;
export const MODELS_CACHE_MS = 60 * 60 * 1000;
/** The browser sign-in's loopback closes after this long without a valid callback. */
export const LOOPBACK_IDLE_MS = 10 * 60 * 1000;
/** The device code is polled for at most this long when OpenAI gives no expiry. */
export const DEVICE_MAX_MS = 15 * 60 * 1000;
export const DEVICE_DEFAULT_INTERVAL_S = 5;
export const DEVICE_SLOW_DOWN_S = 5;
/** Refresh when less than this remains (or 20 % of the token's lifetime, whichever is longer). */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** Without an expiry, refresh a sign-in older than this (Codex's own rule). */
export const REFRESH_WITHOUT_EXPIRY_MS = 8 * 24 * 60 * 60 * 1000;
/** A usage-limit reply is retried once after this (it sometimes fires wrongly). */
export const USAGE_LIMIT_RETRY_MS = 2_000;

/* ── Defaults when the model list says nothing ──────────────────────────────────────────────── */

export const DEFAULT_CONTEXT = 128_000;
export const DEFAULT_MAX_OUTPUT = 32_000;

/** The model a plan request names when the user left the choice to the plan. */
export const PLAN_DEFAULT_MODEL = "default";
