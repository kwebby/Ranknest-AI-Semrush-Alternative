# Demo mode

Demo mode runs the whole app on made-up data. It needs no accounts and no keys, works offline, and costs nothing. It's
for trying the app, taking screenshots, and working on a page without paying for its data.

## Start it

From the repository's top folder:

```
npm run setup    # once, it installs and builds the app
npm run demo
```

This starts the app on http://localhost:7172 with its own data folder, and fills it with a made-up shop's
work: audits, searches, AI Visibility checks, canvases, chats and more. Filling takes 2 to 3 minutes, and the app can
be used meanwhile.

Demo mode is on only when `RANKNEST_SAMPLE` is `1`. Without it, nothing in this folder is loaded, and the demo's own
addresses answer 404.

## What it does

- **It answers for outside services.** Every request the app makes to DataForSEO, an AI provider, Google and so on is
  answered inside the app by the files in `hosts/`. The rest of the app's code is the same as in a normal run.
- **It blocks everything else.** `guard.ts` stops connections to anywhere but this computer, and stops the app from
  starting other programs. A request nobody answers fails as if that service were down, and is written to
  `sample-blocked.log` in the data folder.
- **It keeps to its own data folder.** Demo mode writes a file called `demo-mode.txt` in it. It won't start in a folder
  that has other work in it but not that file, or in one with a real key or a real Google sign-in (`folder.ts`).
- **It ignores your keys.** Settings and keys in the environment are cleared before anything reads them (`setup.ts`).

Everything in it is made up: people, shops, streets, phone numbers and results. Websites end in `.example` or are
`example.com`. Cities are real, so the maps make sense. Live data from X isn't part of the demo.

## What's where

| File | What it does |
| --- | --- |
| `index.ts` | Turns demo mode on (called by `instrumentation.ts`) |
| `folder.ts`, `guard.ts`, `setup.ts` | The data folder check, the block, and the made-up keys and sign-in |
| `world.ts` | The made-up sites, people and dates that everything else agrees on |
| `site.ts`, `search.ts`, `analytics.ts`, `bing/` | The pages of example.com, and its Search Console, Analytics and Bing data |
| `hosts/` | One file or folder for each outside service |
| `asof.ts`, `backdate.ts` | Answers from an earlier day, and earlier dates for saved work, so the demo has a past |
| `seed/fill.mjs` | Fills an empty demo through the app's own addresses. It's safe to run again |

## Add a made-up service

1. Add a file in `hosts/` that exports `services`, a list of `{ name, match, handle }` (`types.ts`). `match` gets the
   host and address. `handle` returns a `Response`, or `undefined` when it doesn't know the request.
2. Add it to the list in `hosts/index.ts`. The first match answers, so put it before `web`, which answers for whole
   websites.
3. Use the helpers in `reply.ts`, and `seeded()` in `world.ts` instead of `Math.random()`, so the same request always
   gets the same answer. Use `sampleNow()` instead of the current time.
4. Give the answer the exact shape the real service does, and return its errors too. The test should call the app's own
   client for that service, not the made-up one.

To show the new service's work in a fresh demo, add a step to `seed/steps.mjs`.

## Test it

From `frontend/`:

```
node scripts/test.mjs sample
```

The tests use no network. `__tests__/normal-mode.test.ts` checks that a normal run never loads this folder. If you add
an import of it anywhere in the app, make it a dynamic import behind a check of `RANKNEST_SAMPLE`, as
`instrumentation.ts` does, and add the file to the list in that test.
