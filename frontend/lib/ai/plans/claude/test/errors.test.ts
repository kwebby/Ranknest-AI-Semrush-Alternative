// Claude Code's failures as PlanErrorCode codes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPlanError } from "../../types";
import { classifyFailure, isAccountError, MESSAGES, parseResetsAt, retryLine, scrub } from "../errors";

describe("scrub", () => {
  it("removes token-shaped text and cuts to 200 characters", () => {
    // The shapes of real tokens, put together here so that secret scanners don't stop at them.
    const jwt = ['{"alg":"HS256"}', '{"sub":"x"}', "signature-value"].map((part) => Buffer.from(part).toString("base64url")).join(".");
    const out = scrub(`failed: Bearer abc.def-ghi token=zzzzzz ${["sk", "ant", "api03", "ABCDEFGHIJ"].join("-")} ${jwt} ${"q1".repeat(20)}`);
    assert.doesNotMatch(out, /abc\.def|zzzzzz|sk-ant|eyJ|q1q1/);
    assert.match(out, /\[redacted\]/);
    assert.ok(scrub("x".repeat(10) + " " + "word ".repeat(100)).length <= 200);
    assert.equal(scrub(null), "");
  });
});

describe("parseResetsAt", () => {
  const now = new Date(2026, 8, 26, 14, 0, 0); // local 2:00pm, a Saturday
  it("reads the epoch form", () => {
    assert.equal(
      parseResetsAt("Claude AI usage limit reached|1790000000", now),
      new Date(1790000000 * 1000).toISOString(),
    );
  });
  it('reads "resets 3:45pm" as the next such moment, local time', () => {
    const at = new Date(parseResetsAt("You've hit your session limit · resets 3:45pm", now)!);
    assert.deepEqual([at.getDate(), at.getHours(), at.getMinutes()], [26, 15, 45]);
    const tomorrow = new Date(parseResetsAt("resets 9am", now)!);
    assert.deepEqual([tomorrow.getDate(), tomorrow.getHours()], [27, 9]);
  });
  it("reads a weekday", () => {
    const at = new Date(parseResetsAt("You've hit your weekly limit · resets Mon 12:00am", now)!);
    assert.deepEqual([at.getDay(), at.getHours(), at.getDate()], [1, 0, 28]);
  });
  it("is null when nothing names a time", () => {
    assert.equal(parseResetsAt("usage limit reached", now), null);
  });
});

describe("classifyFailure", () => {
  const base = { modelName: "Sonnet", now: new Date("2026-09-26T12:00:00Z") };
  const cases: [Record<string, unknown>, string][] = [
    [{ errorCategory: "authentication_failed" }, "not-signed-in"],
    [{ text: "Not logged in · Please run /login" }, "not-signed-in"],
    [{ text: "Login expired · Please run /login" }, "not-signed-in"],
    [{ text: "Invalid API key · Please run /login" }, "not-signed-in"],
    [{ errorCategory: "account_on_hold" }, "internal"],
    [{ errorCategory: "oauth_org_not_allowed" }, "internal"],
    [{ errorCategory: "billing_error" }, "internal"],
    [{ errorCategory: "rate_limit" }, "plan-limit"],
    [{ text: "You've hit your session limit · resets 3:45pm" }, "plan-limit"],
    [{ errorCategory: "model_not_found" }, "model-not-in-plan"],
    [{ errorCategory: "overloaded" }, "busy"],
    [{ text: "API Error: Repeated 529 Overloaded errors" }, "busy"],
    [{ text: "Unable to connect to API (ECONNREFUSED)" }, "network"],
    [{ text: "Prompt is too long" }, "too-long"],
    [{ stderr: "error: unknown option '--include-partial-messages'" }, "update-required"],
    [{ text: "something odd" }, "internal"],
  ];
  for (const [evidence, code] of cases) {
    it(`${JSON.stringify(evidence)} → ${code}`, () => {
      const err = classifyFailure({ ...base, ...evidence });
      assert.equal(isPlanError(err), true);
      assert.equal(err.code, code);
      assert.equal(err.source, "claude");
    });
  }

  it("marks account problems so the status can say 'error' rather than a transient failure", () => {
    assert.equal(isAccountError(classifyFailure({ ...base, errorCategory: "account_on_hold" })), true);
    assert.equal(isAccountError(classifyFailure({ ...base, text: "something odd" })), false);
    assert.equal(classifyFailure({ ...base, errorCategory: "billing_error" }).message, MESSAGES.account);
  });

  it("writes plain messages and never quotes a token", () => {
    assert.equal(classifyFailure({ ...base, errorCategory: "authentication_failed" }).message, MESSAGES.notSignedIn);
    assert.equal(
      classifyFailure({ ...base, errorCategory: "model_not_found" }).message,
      "Sonnet isn't available on your Claude plan. Pick another model in Settings → API keys & models.",
    );
    assert.equal(classifyFailure({ ...base, stderr: "error: unknown option '--x'" }).message, MESSAGES.unknownOption);
    const other = classifyFailure({ ...base, text: `boom ${["sk", "ant", "oat01", "SECRET".repeat(3)].join("-")}` });
    assert.match(other.message, /^Claude Code stopped with an error: boom/);
    assert.ok(!other.message.includes("SECRET"));
    for (const m of Object.values(MESSAGES)) assert.ok(!/OpenRouter key in Settings → AI\b/.test(m), m);
  });

  it("carries the reset time of a limit", () => {
    const err = classifyFailure({ ...base, text: "Claude AI usage limit reached|1790000000" });
    assert.equal(err.code, "plan-limit");
    assert.equal(err.resetsAt, new Date(1790000000 * 1000).toISOString());
    assert.match(err.message, /^You've reached your Claude plan's usage limit\. It resets in about/);
    const unknown = classifyFailure({ ...base, errorCategory: "rate_limit" });
    assert.equal(unknown.resetsAt, null);
    assert.match(unknown.message, /Try again later\./);
  });

  it("names retry progress in plain words", () => {
    assert.equal(retryLine("rate_limit"), MESSAGES.retryLimit);
    assert.equal(retryLine("overloaded"), MESSAGES.retryBusy);
    assert.equal(retryLine("unknown"), MESSAGES.retryOther);
  });
});
