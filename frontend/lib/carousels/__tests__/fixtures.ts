// Fixtures for the carousel tests and the carousel PDF print harness: real PNG files made with
// node:zlib, and a minimal PDF with a chosen page count. Not a test file: run.mjs only runs
// *.test.ts.
import { crc32, deflateSync } from "node:zlib";

type Rgb = readonly [number, number, number];

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * A real RGB PNG, `w` × `h`, filled with `fill`. With `band`, the top `bandRows` rows are that
 * colour instead and a frame of it runs round the edge, so a rasterised page shows which slide it
 * is (the band grows with the slide number) and whether anything was cropped (the frame).
 */
export function slidePng(w: number, h: number, fill: Rgb, opts: { band?: Rgb; bandRows?: number; frame?: number } = {}): Buffer {
  const band = opts.band ?? fill;
  const bandRows = Math.max(0, Math.min(h, opts.bandRows ?? 0));
  const frame = Math.max(0, opts.frame ?? 0);
  const row = Buffer.alloc(1 + w * 3);
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    row[0] = 0; // filter: none
    const edgeRow = y < frame || y >= h - frame;
    for (let x = 0; x < w; x++) {
      const c = y < bandRows || edgeRow || x < frame || x >= w - frame ? band : fill;
      row[1 + x * 3] = c[0];
      row[2 + x * 3] = c[1];
      row[3 + x * 3] = c[2];
    }
    rows.push(Buffer.from(row));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A minimal PDF with `pages` page objects, the way lib/pdf/pages counts them. `note` goes in a
 * comment, so two prints of the same page count are different bytes (Chromium stamps a date).
 */
export function fakePdf(pages: number, note = ""): Buffer {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ");
  const objects = Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 810 1012.5] >> endobj`);
  return Buffer.from(
    [
      "%PDF-1.4",
      `% ${note.replace(/[\r\n]/g, " ")}`,
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      `2 0 obj << /Type /Pages /Kids [${kids}] /Count ${pages} >> endobj`,
      ...objects,
      "trailer << /Root 1 0 R >>",
      "%%EOF",
      "",
    ].join("\n"),
    "latin1",
  );
}
