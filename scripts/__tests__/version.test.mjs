import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { FRONTEND, ROOT, VERSION } from "../launcher/settings.mjs";

const read = (...at) => readFileSync(path.join(...at), "utf8");
describe("the version", () => {
  it("is the same everywhere", () => {
    assert.equal(JSON.parse(read(FRONTEND, "package.json")).version, VERSION);
    assert.equal(JSON.parse(read(FRONTEND, "package-lock.json")).version, VERSION);
    assert.equal(/version: "([^"]+)"/.exec(read(FRONTEND, "lib", "changelog.ts"))[1], VERSION);
    assert.equal(/^## (\S+)/m.exec(read(ROOT, "CHANGELOG.md"))[1], VERSION);
  });
});
