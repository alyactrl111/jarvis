# Jarvis

Sage's personal voice assistant web app (iPhone home-screen app).

- **Jarvis tab:** tap the orb and talk ("Play my gym playlist", "What's the Apex map?")
- **Music tab:** Spotify controls and playlists
- **Apex tab:** live map rotation and meta

Hosted with GitHub Pages from the `gh-pages` branch. No secrets live in this code:
Spotify login uses PKCE (no client secret), and the Apex API key is pasted once in the app and stays on the phone.

## Shop (Gumroad)

Jarvis can check your Gumroad planner sales.

- **Lab tab → Shop panel:** your products, plus sales for today, 7 days, 30 days and all time.
- **Say:** "How are my sales?", "Any sales today?", "Last sale", "Check my shop".
- **Setup (once):** Gumroad → Settings → Advanced → Applications → create an app → Generate access token. Paste it in the Shop panel. It is saved only on your phone.
- **Products** are listed in `shop.js`. Covers and the listing text are in `shop/`.
- **Never put the planner PDFs in this repo.** It is public, so anyone could download them for free. They live only on Gumroad.
