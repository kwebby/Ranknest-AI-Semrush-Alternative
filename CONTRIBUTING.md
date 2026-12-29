# Contributing

Bug reports, fixes and new ideas are welcome. For anything larger than a small fix, open an issue first, so nobody
spends a weekend on something that turns out not to fit.

## Working on it

You need Node.js 22.18 or newer. (The app itself runs on any Node 22, but a few tests are TypeScript that Node reads directly.)

```bash
npm run setup       # packages and a first build
npm run dev         # the app from its source, at http://localhost:7171
npm run demo        # the built app on made-up data, at http://localhost:7172
npm run typecheck
npm test            # every test. npm test -- lib/audit runs only those
```

`npm run dev` uses your own data folder. To keep your work apart from your real data, start it with another one:
`RANKNEST_HOME=~/ranknest-dev npm run dev`.

## Where things are

| Folder | What it holds |
|---|---|
| `scripts/` | the launcher: starts the app, prints PDFs, runs the crawler, finishes a restore |
| `frontend/app/` | pages, and the API they call |
| `frontend/components/` | what the pages are made of |
| `frontend/lib/` | everything that isn't on screen, one folder for each subject |
| `frontend/sample/` | demo mode: a made-up world that answers instead of the real services |
| `crawler/` | the optional Python crawler |

Most files start with a comment that says what they do and why they do it that way. Read it before you change one.

## Tests

- **Tests never contact a real service.** `npm test` gives each test an empty home folder and refuses connections to
  other computers. Use a made-up answer, like the tests around yours do.
- **Never use a real key, site, name or email address**, not even an old one. Use `example.com`, names ending in
  `.example`, and keys that look nothing like real ones: GitHub refuses a push that looks like it holds a secret.
- `npm test` counts tests as well as checking exit codes, because Node can report success when tests were cancelled.
- `npm test -- --proofs` is for when you change the tests that keep one site's data from reaching another. It takes the
  protections out one at a time and checks that a test notices. It can take half an hour.
- If you change a page, look at it in a browser, in light and dark, and in a narrow window.

## Code

- TypeScript is strict, and `npm run typecheck` must be clean.
- There's no formatter. Follow the file you're in. Lines are often long, and that's fine.
- Comments say why, not what.
- **Nothing is bought without a press.** Show the provider's price before it (`lib/dataforseo/prices.ts`), and ask first
  when it's more than a few cents. Opening, reloading or linking to a page never buys anything (the dashboard's few AI
  lines are the one exception), and a paid request is never retried by itself.
- **Anything that changes data refuses other websites** (`lib/http/sameOrigin.ts`), because any page in the same browser
  can send requests to this app.
- **Anything that fetches an address someone else wrote** goes through `lib/http/publicUrl.ts` or the crawler's `netguard.py`,
  which refuse this computer and the local network.
- New packages need a licence that fits the AGPL, and a line in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
- Write for people who don't know the code: say what went wrong and what to do about it.

## Sending it in

Keep a pull request to one subject, and say what changed and how you checked it. By sending it you agree that it's
published under this project's licence, [AGPL-3.0](LICENSE), and that you have the right to offer it.

Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md). Found a security problem? Don't open an issue:
[SECURITY.md](SECURITY.md) says what to do instead.
