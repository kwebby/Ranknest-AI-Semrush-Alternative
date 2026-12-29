# Third-party notices

Material from other projects that is copied into these icon files. (npm dependencies carry their own
licences; the fonts' licence is in `app/fonts/LICENSES.txt`.)

## Brand logos: `brands.tsx`

The SVG path data comes from two open icon sets; each entry in `BRANDS` records its `source`.

### lobe-icons

- Project: https://github.com/lobehub/lobe-icons (npm `@lobehub/icons-static-svg` 1.95.1)
- Used for: ChatGPT, Claude, Anthropic, Gemini, Perplexity, Grok, xAI, DeepSeek, Mistral, Meta AI,
  Microsoft Copilot, Midjourney, Hugging Face, Ollama, Qwen, Kimi, NotebookLM, ElevenLabs, Runway,
  Suno, Lovable, v0, Google, Bing, Figma.
- Licence: MIT

```
MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The same notice is kept as a `/*! … */` banner at the top of `brands.tsx`.

### Simple Icons

- Project: https://simpleicons.org (npm `simple-icons` 16.32.0)
- Used for: X, Instagram, Facebook, YouTube, YouTube Shorts, TikTok, Threads, Reddit, Pinterest,
  Snapchat, WhatsApp, Telegram, Discord, Bluesky, Mastodon, Medium, Substack, Twitch, Spotify,
  Apple Podcasts, Quora, Tumblr, Meta, Product Hunt, Hacker News (Y Combinator), Cursor,
  Search Console, Google Analytics, Google Ads, Tag Manager, Gmail, Google Drive, Google Docs,
  Google Calendar, Google Meet, Google Maps, Zoom, Calendly, Notion, Framer, Zapier, GitHub,
  WordPress, Shopify, Webflow, Wix, Squarespace, HubSpot, Semrush, Trello, Asana, ClickUp,
  Airtable, Buffer, Trustpilot.
- Licence: CC0 1.0 Universal (public domain dedication) —
  https://creativecommons.org/publicdomain/zero/1.0/. None of the icons used carries a separate
  per-icon licence in the package's data file (checked against `simple-icons.json` for 16.32.0).
  No attribution is required; it is recorded here for provenance.

### Drawn in-house

LinkedIn and Slack were removed from Simple Icons at the brands' request and are not in lobe-icons.
Both are drawn in `brands.tsx` from their plain geometry (LinkedIn: a rounded square with "in"
knocked out; Slack: four pill-and-nub pairs on a 122.8 grid).

Canva is deliberately absent: its mark is a script wordmark with no open path data, and a traced
imitation would be a wrong logo.

### Trademarks

Every logo above is a trademark of its owner. The icon licences cover the drawings, not the marks.
They appear only so you can label items on your own planner board (for example "post this
on LinkedIn"); their presence implies no endorsement of or affiliation with RanknestAI. Brand
colours are the owners' published colours; the marks are not altered beyond a dark-theme ink for
black marks and a white or black fill behind knocked-out glyphs so they read on any background.

## Emoji stickers — `components/planner/stickers.ts`

No emoji artwork is bundled. Stickers are Unicode characters drawn by the operating system's own
colour-emoji font (Apple Color Emoji on macOS, Segoe UI Emoji on Windows) at display time.
