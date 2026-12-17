# Jarvis

Sage's personal voice assistant web app (iPhone home-screen app).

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
