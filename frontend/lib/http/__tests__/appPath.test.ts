// isAppPath, the one test every "open it in place" decision makes, on the hrefs a prompt-injected
// model answer can carry. The second half shows the reason for each refusal: what the browser's own
// URL parser makes of the same string, resolved against the app's origin. Pure: no server.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isAppPath } from "../appPath";

const APP = "http://127.0.0.1:7171";
const where = (href: string) => new URL(href, `${APP}/ai/chat`);

/** Each of these starts with exactly one "/" and still leaves the app. */
const ESCAPES = ["/\\evil.example/x", "/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "/\\\\evil.example"];

describe("isAppPath", () => {
  it("accepts the app's own page paths, queries and fragments", () => {
    for (const ok of ["/", "/library/item/3", "/flow/12?x=1#a", "/seo/audit/abc", "/api/library/file?name=2026-10%2Fa.png", "/x?q=two%20words"]) {
      assert.equal(isAppPath(ok), true, ok);
    }
  });

  it("refuses a backslash, tab or newline after the first slash: the parser makes them //host", () => {
    for (const bad of ESCAPES) {
      assert.equal(isAppPath(bad), false, JSON.stringify(bad));
      assert.equal(where(bad).hostname, "evil.example", `${JSON.stringify(bad)} really is another site`);
    }
  });

  it("keeps a percent-encoded backslash, which the parser leaves as a harmless path on this origin", () => {
    assert.equal(isAppPath("/%5Cevil"), true);
    assert.equal(where("/%5Cevil").origin, APP);
    assert.equal(where("/%5Cevil").pathname, "/%5Cevil");
  });

  it("refuses protocol-relative, absolute and script URLs", () => {
    for (const bad of ["//evil", "//evil.example/x", "https://x", "http://127.0.0.1:7171/flow/1", "javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "flow/7", ""]) {
      assert.equal(isAppPath(bad), false, bad);
    }
  });

  it("refuses a path that resolves to //host, which re-serialising pathname would hand on", () => {
    assert.equal(where("/.//evil.example").pathname, "//evil.example");
    assert.equal(isAppPath("/.//evil.example"), false);
    assert.equal(isAppPath("/a/..//evil.example"), false);
    // A doubled slash later in the path is only a path.
    assert.equal(isAppPath("/a//b"), true);
  });

  it("refuses whitespace and control characters anywhere, encoded ones are fine", () => {
    for (const bad of ["/x?q=two words", "/x#a b", "/flow/12 onmouseover=x", " /flow/12", "/flow/12\u0000", "/flow\u007f", "/x y", "/x "]) {
      assert.equal(isAppPath(bad), false, JSON.stringify(bad));
    }
  });

  it("refuses what is not a string", () => {
    for (const bad of [null, undefined, 7, {}, ["/flow/1"]]) assert.equal(isAppPath(bad), false, String(bad));
  });
});
