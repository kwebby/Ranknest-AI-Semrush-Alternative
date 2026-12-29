// The quick note's editor (../NoteBody.tsx) is the only one in the mini chat, the quick note and AI chat,
// and it uses the shared rules that keep other sites' pictures, sounds and videos out of it. What those
// rules do, in every editor: `node lib/pictures/editor/__tests__/run.mjs`.
// `node components/minichat/__tests__/run.mjs`
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe("the quick note's editor", () => {
  it("has all four parts, and saves with the real addresses", () => {
    const body = read("../NoteBody.tsx");
    assert.match(body, /const extensions = \[pictureExtension\(notePictures\)\];/);
    assert.match(body, /useCreateBlockNote\(\{\s*uploadFile,\s*resolveFileUrl,\s*extensions,/);
    assert.match(body, /const resolveFileUrl = async \(url: string\) => notePictures\.file\(url\);/);
    assert.match(body, /\{\.\.\.notePictures\.copies\}/);
    assert.match(body, /formattingToolbar=\{false\}[\s\S]*<PictureToolbar pictures=\{notePictures\} \/>/);
    assert.match(body, /hideAddresses\(editor\.tryParseMarkdownToBlocks\(/);
    assert.match(body, /showAddresses\(editor\.blocksToMarkdownLossy\(hideAddresses\(editor\.document\)\)\)/);
  });

  it("is the only editor in the mini chat, the quick note and AI chat", () => {
    for (const folder of ["../", "../../aichat/"]) {
      for (const file of readdirSync(new URL(folder, import.meta.url)).filter((f) => /\.tsx?$/.test(f) && f !== "NoteBody.tsx")) {
        assert.doesNotMatch(read(folder + file), /from "(?:@blocknote\/|@tiptap\/|prosemirror-view|@\/components\/planner\/NoteEditor)/, file);
      }
    }
  });
});
