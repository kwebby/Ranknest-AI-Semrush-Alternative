// Profile pictures are never loaded from another site (../localPicture), and the shell's own files
// hold no address on the web to load anything from.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const { localPicture } = await import("../localPicture");
const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

describe("a picture's address", () => {
  it("may be one of the app's files, or an image held in the address itself", () => {
    for (const src of ["/avatars/me.png", "/api/library/file?name=a.png", "data:image/png;base64,iVBORw0KGgo=", "data:image/webp;base64,AAAA"]) assert.equal(localPicture(src), src);
  });

  it("is never on another site, and never something that can run", () => {
    for (const src of [
      "https://images.unsplash.com/photo-1", "http://127.0.0.1:9/x.png", "//evil.example/x.png", "/\\evil.example/x.png", "/\t/evil.example/x.png",
      "data:image/svg+xml;base64,PHN2Zz4=", "data:text/html;base64,PHA+", "javascript:alert(1)", "blob:https://evil.example/1", "me.png", "", null, undefined,
    ]) assert.equal(localPicture(src), null, String(src));
  });
});

describe("the shell's own files", () => {
  it("hold no web address", () => {
    const list = (dir: string): string[] =>
      readdirSync(path.join(frontend, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "__tests__" ? [] : list(`${dir}/${e.name}`)) : [`${dir}/${e.name}`]));
    const files = [...list("components/layout"), ...list("components/v2/shell"), ...list("components/notifications"), "components/CommandPalette.tsx", "components/minichat/Dock.tsx", "app/(app)/layout.tsx"];
    assert.ok(files.length > 20, `checked ${files.length}`);
    for (const file of files) {
      const found = [...readFileSync(path.join(frontend, file), "utf8").matchAll(/(?:https?:)?\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi)].map((m) => m[0]);
      // A stand-in used to check addresses. It's never requested, and .invalid never exists.
      assert.deepEqual(found.filter((f) => f !== "http://app.invalid"), [], file);
    }
  });
});
