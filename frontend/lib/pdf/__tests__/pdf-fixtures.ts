// PDFs for the page counters (lib/pdf/pages.ts and scripts/launcher/print-rules.mjs), shaped the way
// Chromium's Skia writer lays them out. Not a test file: run.mjs only runs *.test.ts.

/**
 * Two pages, while report text spells "/Type /Page" six more times where a count must not look:
 * a comment, the /Title that <title> becomes, a nested and escaped /Subject string, a link's /URI,
 * and a content stream. The stream also holds unbalanced "(" bytes, as a compressed one does now
 * and then, so a reader that took it for a string would run on through both page objects.
 */
export const TRICKY_PDF = Buffer.from(
  [
    "%PDF-1.4",
    "% /Type /Page in a comment",
    "1 0 obj",
    "<</Title (Shop /Type /Page review)",
    "/Subject (nested (and /Type /Page) parens, escaped \\) /Type /Page \\( too)>>",
    "endobj",
    "2 0 obj",
    "<</Type /Annot /Subtype /Link /A <</Type /Action /S /URI /URI (https://example.com/Type/Page)>>>>",
    "endobj",
    "3 0 obj",
    "<</Filter /FlateDecode /Length 32>> stream\r",
    "\x00(\xff /Type /Page \x9c(( x\x01",
    "endstream",
    "endobj",
    "4 0 obj",
    "<</Type /Page /Parent 6 0 R /Annots [2 0 R] /Contents 3 0 R>>",
    "endobj",
    "5 0 obj",
    "<</Type/Page/Parent 6 0 R>>",
    "endobj",
    "6 0 obj",
    "<</Type /Pages /Kids [4 0 R 5 0 R] /Count 2>>",
    "endobj",
    "7 0 obj",
    "<</Type /Catalog /Pages 6 0 R /PageLabels <</Nums [0 <</S /D>>]>>>>",
    "endobj",
    "trailer <</Root 7 0 R /Info 1 0 R>>",
    "%%EOF",
  ].join("\n"),
  "latin1",
);

/** Page objects out of sight (as in an object stream): only the page tree's /Count is left, and a string imitating one. */
export const COUNT_ONLY_PDF = Buffer.from(
  "%PDF-1.7\n1 0 obj <</Title (fake /Type /Pages /Count 99)>> endobj\n2 0 obj <</Type /Pages /Kids [] /Count 7>> endobj\n%%EOF\n",
  "latin1",
);
