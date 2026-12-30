# Jarvis

A personal voice assistant web app (iPhone home-screen app).

- **Jarvis tab:** tap the orb and talk ("Play my gym playlist", "What's the Apex map?")
- **Music tab:** Spotify controls and playlists
- **Apex tab:** live map rotation and meta

Hosted with GitHub Pages from the `gh-pages` branch. No secrets live in this code:
Spotify login uses PKCE (no client secret), and the Apex API key is pasted once in the app and stays on the phone.

## Shop tab (Gumroad + Etsy)

Jarvis has a **Shop** tab (the $ button) for your planner business.

- **Money boxes:** sales for today, 7 days, 30 days and all time (from Gumroad).
- **Bar chart:** one bar per day for the last 7 days.
- **Monthly goal:** set a money goal and watch the bar fill up.
- **New sale alert:** when you open Jarvis and there are new sales, it pops up "💰 New sale!".
- **My products:** your planners, with cover, price, links and a **Copy listing** button (title, description and tags, ready to paste into Gumroad or Etsy).
- **My shops:** Gumroad (live sales) and Etsy (links for now; live Etsy sales come later).
- **Say:** "How are my sales?", "Any sales today?", "Last sale", "Open my shop".
- **Setup (once):** Gumroad → Settings → Advanced → Applications → create an app → Generate access token. Paste it in the Shop tab. It is saved only on your phone.
- **Products and shop links** live in `shop.js`. Covers and the listing text are in `shop/`.
- **Never put the planner PDFs in this repo.** It is public, so anyone could download them for free. They live only on Gumroad/Etsy.

## Subs tab (subscriptions)

Every subscription in one place: what it costs, when it renews next, and how to cancel it.

- **Add them** by tapping a common service, typing one in, or pasting a list (one per line, like `Netflix $17.99 monthly Jan 5`).
- **Notes:** every subscription has an "Add a note" box. Type and press Enter, as many as you like. Or say "Add a note to Netflix: shared with my sister".
- **Heads up:** anything renewing in the next 3 days shows in the Today briefing.
- **Find ones you forgot:** links to the Apple, Google Play, PayPal and Amazon pages that list them.
- **Say:** "What are my subscriptions?", "What renews next?", "Add a subscription".
- **Private:** your list is saved only on your phone (and in backups you save). `subs.js` is public and holds only the service names and links.

## AI tab (AI news)

Anthropic news first, then four topics: safety, new models, regulation and progress.

- **Sources and sorting words** live in `ainews.js`. To add a source, add one line to `feeds`.
- **Say:** "What's new in AI?", "AI safety news", "Any new AI models?", "AI regulation news", "Anthropic news".
- **How it gets news:** `.github/workflows/ai-news.yml` collects every source once an hour with `tools/fetch-ainews.mjs` and saves one file on the `news-data` branch, so your phone only contacts GitHub. A source that doesn't answer keeps its last good stories for 3 weeks.
- **Backup:** the app asks rss2json.com (free, no key) only for sources missing from that file, or for all of them if the file is over 6 hours old.
- **Link rule:** every source lists its own `hosts`. A story that links anywhere else is thrown away.
- The workflow only runs from the `main` branch, and it can only write to this repo.
- The last headlines are saved on the phone, so the tab still opens with no signal.
