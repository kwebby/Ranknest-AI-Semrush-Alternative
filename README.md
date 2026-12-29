# Ranknest AI - Semrush Alternative

RanknestAI is an SEO and AI-search toolkit that runs on your own computer, with your own API keys. It has no account, no
subscription and no limits. You pay each provider its own price, directly.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/performance-dark.webp">
  <img alt="Search performance of a made-up shop: clicks, impressions, CTR and position, with charts and its top queries" src="docs/images/performance-light.webp">
</picture>

<sub>All pictures show demo mode. Its shop, people and numbers are made up.</sub>

## What it does

| | |
|---|---|
| **Search Console and Analytics** | Clicks, positions, what changed and why. Reports for pages close to the top, pages that compete with each other, indexing, AI traffic and Bing |
| **Site Audit** | Crawls your site and explains what to fix, in order, with pages, images, structured data and a PDF for a client |
| **AI search** | Whether ChatGPT, Gemini, Claude, Perplexity and Google's AI mention you, what they say, and who they cite instead |
| **Research** | Keywords, live search results, backlinks and competitors, through DataForSEO |
| **Local** | Map rankings around a business, competitors, reviews and replies, with schedules you can put a price limit on |
| **Writing** | AI Flow from research to a finished article, a Brand Voice, internal links and `llms.txt` |
| **Social** | Carousels, thumbnails, and posts for X |
| **AI chat and Brain** | A chat that can use the tools above, and remembers what you did for each site |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/audit-dark.webp">
  <img alt="A finished site audit: its two scores, the issues found and how each category did" src="docs/images/audit-light.webp">
</picture>

## Next to Semrush

It's for the same kinds of work: keyword research, competitors, backlinks, site audits, local rankings, AI answers and
content. The difference is where the numbers come from. RanknestAI has no keyword or backlink database of its own. It buys
each lookup from a provider, mostly DataForSEO, with your key, and reads your own Search Console and Analytics for free. So
it finds only what those providers have, and its numbers won't be the same as Semrush's. It doesn't check a list of
keywords in Google's normal results every day: your positions come from Search Console, and rank tracking is for Google
Maps. It's made for one person at one computer. There's no login and no support desk, and schedules run only while the
app does.

Semrush is a trademark of its owner. This project isn't connected with Semrush, and Semrush doesn't endorse it.

## Start it

You need [Node.js](https://nodejs.org) 22 or newer, [Git](https://git-scm.com), and 3 GB of free space for the setup, which
leaves about 1 GB in use. It's made for macOS, Windows and Linux.

```bash
git clone https://github.com/kwebby/Ranknest-AI-Semrush-Alternative.git ranknestai && cd ranknestai
npm run setup
npm start
```

Setup takes a few minutes. Then open **http://localhost:7171**. Stop the app with `Ctrl+C`.

**Just looking?** After the setup, `npm run demo` opens the whole app at http://localhost:7172 with a made-up shop already in it. It uses
no keys, no internet and none of your data, so you can press every button.

> [!WARNING]
> **RanknestAI is for one person, on their own computer. It has no login.** Whoever can open it can spend your money, and
> read, change and delete your data. So it listens to this computer only (`127.0.0.1`), and refuses any other address.
> Don't put it on the internet. [Using it from another computer](#using-it-from-another-computer) says what's possible.

## Your keys

Add keys in **Settings → API keys & models**, whenever you need one. Every page works without them, shows sample
data that's marked as such, or says which key it needs. You can also put them in [`.env.local`](.env.example). Each key
goes only to the service it belongs to, and into a backup or a team's shared settings if you choose to put it there.

| Key | What it's for | What it costs you |
|---|---|---|
| [DataForSEO](https://app.dataforseo.com) | Keywords, search results, backlinks, AI answers, AI mentions, Google Maps data and reviews | Pay as you go. A Google search is $0.0006 to $0.002, a lookup of AI mentions $0.10 and $0.001 a row. [Prices](https://dataforseo.com/pricing) |
| [OpenRouter](https://openrouter.ai/keys) or [OpenAI](https://platform.openai.com/api-keys) | Writing, chat and explanations. One of them is enough | By the model you pick, per word in and out. [OpenRouter](https://openrouter.ai/models), [OpenAI](https://openai.com/api/pricing) |
| OpenAI or OpenRouter | Carousel slides and thumbnails | Per picture. The app shows it first |
| [Google sign-in client](#google-sign-in) | Search Console, Analytics, and exports to Sheets and Drive | Free |
| [Bing Webmaster Tools](https://www.bing.com/webmasters/) | Bing clicks, crawling and AI citations | Free |
| [Google Maps](https://console.cloud.google.com/apis/library/tile.googleapis.com) | The map under the Local pages. Without it, streets are drawn from OpenStreetMap | 100,000 tiles a month free, then $0.60 per 1,000 |
| [YouTube](https://console.cloud.google.com/apis/library/youtube.googleapis.com) | The YouTube tab in Trends | Free, with a daily limit |
| [X API](#live-data-from-x) | Live posts, profiles and trends from X | $0.005 a post, $0.010 a profile |

These are list prices from late 2026, and providers change them. Nothing is bought until you press a button, or a
schedule you made comes up. AI Visibility, Local, Keyword Research, pictures and AI chat show the price first. SERP
Analyzer, Backlink Analyzer, Competitor Analysis, Prompt Research and Brand Performance start when you press their
button, without showing one. Writing costs what your AI model charges. To cap your spending, set a limit in the
provider's account.

One small thing happens without a button. When Search Console has a new day of data, opening the dashboard has your AI
model write a few lines about it, usually for a cent or less. `RANKNEST_DASHBOARD_AI=off` in `.env.local` stops that.

Search Console reports, the crawler, and a Site Audit's crawl are free. With a DataForSEO key, an audit also measures Core
Web Vitals (up to $0.04) and AI Visibility (it shows the price and asks). Both can be turned off in the audit's settings.

### Google sign-in

Google wants every copy of an app like this to have its own sign-in client. It's free and takes about ten minutes:

1. In the [Google Cloud console](https://console.cloud.google.com/), make a project and turn on the **Search Console**,
   **Analytics Data**, **Analytics Admin**, **Sheets** and **Drive** APIs.
2. Under **Google Auth Platform**, set up the consent screen as *External*, and add your own address as a test user.
3. Under **Clients**, make a client of the type *Web application*, with this redirect address:
   `http://localhost:7171/api/gsc/auth/callback`
4. Paste its ID and secret into **Settings → API keys & models**. Then connect your sites on the **Properties** page.

While the project is in testing, Google ends each sign-in after 7 days. Publishing it in the Google console stops that.
Google then shows a warning about an unverified app, which is your own.

### Using a plan instead of a key

This is off unless you add it. **Settings → Where AI runs → Add my own plan** runs the AI features on your ChatGPT plan, or
on your Claude plan through the Claude Code that's installed on your Mac. This is experimental. Whether you may use a plan this way is between you and the provider, so read
[OpenAI's](https://openai.com/policies/) and [Anthropic's](https://www.anthropic.com/legal/consumer-terms) terms first.
It can stop working at any time. An API key is the way both of them offer for other apps.

### Live data from X

Optional, and off until you add a token. Everything else works without it: writing, scoring, drafts, the calendar, and a
voice learned from posts you paste or upload. X doesn't let a tool require its users to have an X app of their own,
and this one doesn't.

With an X developer app of your own, RanknestAI can also read profiles, posts and trends through X's own API. It only
reads: it never posts, and nobody signs in with X.

1. Make an app at [console.x.com](https://console.x.com), buy credits, and set a spending limit there.
2. Put its Bearer Token in **Settings → API keys & models → X API (optional)**, or in `.env.local` as `X_BEARER_TOKEN`.

X charges you for what is read: about $0.005 a post, $0.010 a profile or a post's author, and $0.010 a list of trends.
The most a run can cost is shown before it starts, and what was really read afterwards. Searches cover the last 7 days.
`RANKNEST_X_PROVIDER=off` turns it off again.

X's [developer terms](https://developer.x.com/en/developer-terms/agreement-and-policy.html) then apply to you. Among
other things: use one X app for each use, don't train AI models on what you read, don't pass posts on, and remove here
what is deleted on X (**X Master → Settings → Remove a post or person**). The costs, the rules and how to add another
service are in [frontend/lib/x/providers/README.md](frontend/lib/x/providers/README.md).

## The crawler

The app reads pages by itself. Many sites build their pages with scripts, though, and those need a real browser:

```bash
npm run crawler              # downloads about 500 MB, and takes up 1.3 GB
npm run crawler -- remove    # takes it away again
```

It needs [Python](https://www.python.org) 3.10 or newer, and starts and stops with the app from then on. You can do the
same in **Settings → System status**. It opens public pages only, and on your own network nothing but a site you point it
at yourself, such as one you're developing.

**robots.txt.** A copy you run says it's `RanknestAI-SelfHosted`, with a link to
[a page that explains it](https://ranknestai.com/crawler). A site that names
`RanknestAI-SelfHosted` or `RanknestAIBot` in its robots.txt is always obeyed. Rules for every robot (`User-agent: *`) are
obeyed by site crawls too, unless you turn off *Respect robots.txt* in an audit's settings, for a site of your own.

PDFs are printed by the Chrome, Edge, Brave or Chromium that's already on your computer. Without one, a report opens as a
page that you can save as a PDF.

## Updating

Stop the app, then:

```bash
git pull
npm run setup
npm start
```

Your data isn't in the folder you cloned, so an update never touches it. Make a backup first anyway. RanknestAI doesn't
look for updates itself: watch this repository's [releases](https://github.com/kwebby/Ranknest-AI-Semrush-Alternative/releases), or read the
[changelog](CHANGELOG.md).

## Your data

Everything is in `.ranknestai` in your home folder. `RANKNEST_HOME` moves it.

| | |
|---|---|
| `data/` | the database, pictures, documents and settings, with your keys in `data/.env.local` |
| `secrets.key` | locks a saved sign-in to an AI plan. It's outside `data/` on purpose |
| `logs/` | what happened, without your keys |
| `demo/` | demo mode. Delete it to start the demo again from nothing |

**Backups:** Settings → Backup & restore makes one file with everything in it, now or on a schedule, on your disk, in
Google Drive or in a Supabase project of your own. It can be locked with a password. Do it before every update. You can also
stop the app and copy the whole folder.

**What leaves your computer:** only what a tool needs, and only to the service you use it with. Pages you audit or read
are fetched from their own sites. There's no tracking, no update check, and no server of ours.

**To remove everything:** delete the folder you cloned and `.ranknestai`.

## With Docker

```bash
docker compose up -d --build     # Docker Compose 2.24 or newer
```

This starts the app and the crawler, at http://localhost:7171 and from this computer only. Data is kept in a Docker
volume, so make backups in Settings and download them. Settings go in `.env.local`. Demo mode and a Claude plan
aren't available in the container.

## Using it from another computer

The safe way is a tunnel that only you can use. For example, with SSH:

```bash
ssh -L 7171:127.0.0.1:7171 you@that-computer
```

Then open http://localhost:7171 on the computer in front of you. Nothing has to be changed in RanknestAI.

If you put it behind a proxy that makes people sign in, tell the app its address with `RANKNEST_URL`. Listening on your
network directly takes two settings on purpose, `RANKNEST_LISTEN` and `RANKNEST_I_KNOW_THERE_IS_NO_LOGIN`, and also needs
the address in `RANKNEST_ALLOWED_HOSTS`. [`.env.example`](.env.example) explains them.

## When something doesn't work

| What you see | What to do |
|---|---|
| *Another program is using port 7171* | Stop it, or put `RANKNEST_PORT=7180` in `.env.local`. For Google sign-in, change the redirect address too |
| *The code has changed since RanknestAI was last built* | `npm run setup` |
| Setup stops while building | It needs about 5 GB of free memory. Close other programs and try again |
| *redirect_uri_mismatch* from Google | The redirect address in your Google client isn't exactly the one in **Settings → Webhooks** |
| A key can't be changed in Settings | It's set in `.env.local`, which wins. Change it there |
| A page is empty in an audit, or in AI Flow | The site builds it with scripts. Install [the crawler](#the-crawler) |
| No PDF | Install Chrome, Edge, Brave or Chromium, or name yours in `RANKNEST_CHROME_PATH` |
| *RanknestAI answers at http://localhost only* | Open it at `http://localhost:7171`. For another name or address, see [above](#using-it-from-another-computer) |
| Anything else | **Settings → System status** checks every part. The log is in `.ranknestai/logs` |

## Taking part

[CONTRIBUTING.md](CONTRIBUTING.md) shows how it's built and tested. Report security problems [privately](SECURITY.md).

## Licence

[AGPL-3.0](LICENSE). You may use, change and share it. If you let others use a changed version over a network, you have
to offer them its source code. The name and logo [aren't included](TRADEMARKS.md). Other people's work in here is listed
in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

This product includes software developed by UncleCode (https://x.com/unclecode) as part of the Crawl4AI project
(https://github.com/unclecode/crawl4ai).
