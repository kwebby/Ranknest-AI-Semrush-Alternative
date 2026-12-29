# Carousel templates

The styles on the Carousels page. Each one is a description the image model follows, and a few pictures that show what
it looks like. The pictures are drawn from the HTML and SVG in this folder: no photos, no stock images, nothing made by
an AI and nothing copied from someone else's post.

- `designs/<id>.mjs`: one template's slides
- `kit.mjs`: the page they're drawn on, the fonts, and a few shapes
- `render.mjs`: draws them into `public/carousel-refs/<id>/`

## Add a template

1. Add `designs/<id>.mjs`. The id is lower-case words joined by hyphens. Export the design's CSS and its slides, the
   cover first, three to five in all:

   ```js
   export default {
     css: `.s{background:#fff;color:#111}`,
     slides: [`<h1 class="a" style="left:56px;top:80px">The cover</h1>`, `…`, `…`],
   };
   ```

   A slide is 720 × 900. `.a` places something absolutely. The fonts are Inter, JetBrains Mono (`.mono`) and the
   computer's own serif (`.serif`), so serif slides look slightly different on each computer. Use your own words and
   shapes. Don't use anyone's name, logo or picture, or copy a real post.

2. Draw it somewhere else first, and look at every slide:

   ```
   node scripts/carousel-templates/render.mjs <id> --out /tmp/refs --sheet /tmp/sheet.png
   ```

   It needs Chrome, Edge, Brave or Chromium. It tells you when text is cut off, too close to the edge or on top of other
   text. Add `data-bleed` to text that's meant to be.

3. When it looks right, run it again without `--out` and `--sheet`.

4. Add the template to `lib/carousels/templates.ts`, with the same id and the number of slides. Describe the look in
   `imagePrompt` (the cover) and `bodyPrompt` (the other slides): the layout, type, colours and shapes, never a person,
   an account or a brand.

5. Run `node lib/carousels/__tests__/run.mjs templates`. It checks the pictures, their sizes and the descriptions.
