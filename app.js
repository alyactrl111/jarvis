// Jarvis: voice control for Spotify.
// Flow: tap mic -> speech to text -> understand command -> Spotify Web API.
(() => {
  "use strict";

  const CLIENT_ID = (window.JARVIS_CONFIG || {}).SPOTIFY_CLIENT_ID || "";
  // The app's own address, e.g. https://name.github.io/jarvis/
  // This must exactly match the Redirect URI saved in the Spotify dashboard.
  const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, "");
  const SCOPES = [
    "user-read-playback-state",
    "user-modify-playback-state",
    "user-read-currently-playing",
    "playlist-read-private",
    "playlist-read-collaborative",
  ].join(" ");
  const API = "https://api.spotify.com/v1";

  // ---------- small helpers ----------
  const $ = (id) => document.getElementById(id);
  const statusEl = $("status");
  const heardEl = $("heard");
  const replyEl = $("reply");
  const orb = $("mic-btn");

  function setStatus(text, kind = "") {
    $("status-text").textContent = text;
    statusEl.classList.toggle("error", kind === "error");
    statusEl.classList.toggle("ok", kind === "ok");
  }

  // Small pop-up message, used when you're not on the Jarvis tab.
  let toastTimer = null;
  function toast(text) {
    let el = $("toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "toast";
      el.style.cssText = "position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom));transform:translateX(-50%);max-width:88%;background:rgba(18,26,44,0.96);border:1px solid rgba(120,160,220,0.25);color:#e9f2ff;padding:10px 16px;border-radius:14px;font-size:14px;z-index:20;text-align:center;transition:opacity .3s";
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.opacity = "0"; }, 3200);
  }

  // ---------- tabs ----------
  let currentTab = "jarvis";
  function switchTab(name) {
    currentTab = name;
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
    document.querySelectorAll(".tabbtn").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    window.scrollTo(0, 0);
    if (name === "music") refreshMusic();
  }

  function say(text) {
    replyEl.textContent = text;
    if (currentTab !== "jarvis") toast(text);
    try {
      if ("speechSynthesis" in window) {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 1.05;
        speechSynthesis.speak(u);
      }
    } catch (_) { /* speaking out loud is optional */ }
  }

  let connected = false;
  function setConnected(on) {
    connected = on;
    $("login-box").hidden = on;
  }

  // ---------- Spotify login (PKCE: no secret needed) ----------
  function randomString(len) {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const bytes = crypto.getRandomValues(new Uint8Array(len));
    return Array.from(bytes, (b) => chars[b % chars.length]).join("");
  }

  async function sha256base64url(text) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return btoa(String.fromCharCode(...new Uint8Array(hash)))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function login() {
    const verifier = randomString(64);
    const state = randomString(16);
    localStorage.setItem("pkce_verifier", verifier);
    localStorage.setItem("pkce_state", state);
    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      response_type: "code",
      redirect_uri: REDIRECT_URI,
      scope: SCOPES,
      code_challenge_method: "S256",
      code_challenge: await sha256base64url(verifier),
      state,
    });
    location.href = "https://accounts.spotify.com/authorize?" + params;
  }

  function saveTokens(data) {
    localStorage.setItem("access_token", data.access_token);
    if (data.refresh_token) localStorage.setItem("refresh_token", data.refresh_token);
    localStorage.setItem("expires_at", String(Date.now() + (data.expires_in - 60) * 1000));
  }

  async function tokenRequest(body) {
    const res = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error_description || data.error || "Token request failed");
    saveTokens(data);
  }

  async function handleRedirect() {
    const params = new URLSearchParams(location.search);
    if (!params.has("code") && !params.has("error")) return;
    // Clean the address bar either way.
    history.replaceState({}, "", REDIRECT_URI);
    if (params.get("error")) throw new Error("Spotify login was cancelled (" + params.get("error") + ")");
    if (params.get("state") !== localStorage.getItem("pkce_state")) throw new Error("Login check failed, please try again");
    await tokenRequest({
      client_id: CLIENT_ID,
      grant_type: "authorization_code",
      code: params.get("code"),
      redirect_uri: REDIRECT_URI,
      code_verifier: localStorage.getItem("pkce_verifier"),
    });
    localStorage.removeItem("pkce_verifier");
    localStorage.removeItem("pkce_state");
  }

  async function getToken() {
    const expiresAt = Number(localStorage.getItem("expires_at") || 0);
    if (Date.now() < expiresAt) return localStorage.getItem("access_token");
    const refresh = localStorage.getItem("refresh_token");
    if (!refresh) return null;
    await tokenRequest({ client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: refresh });
    return localStorage.getItem("access_token");
  }

  function logout() {
    for (const k of ["access_token", "refresh_token", "expires_at", "playlists_cache2"]) localStorage.removeItem(k);
    setConnected(false);
    setStatus("Spotify not connected");
    renderPlaylists([]);
  }

  // ---------- Spotify API ----------
  async function spotify(method, path, body) {
    const token = await getToken();
    if (!token) { logout(); throw new Error("Please connect Spotify again"); }
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204 || res.status === 202) return null;
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err = new Error((data && data.error && data.error.message) || "Spotify error " + res.status);
      err.status = res.status;
      err.reason = data && data.error && data.error.reason;
      throw err;
    }
    return data;
  }

  async function getPlaylists(force = false) {
    const cached = JSON.parse(localStorage.getItem("playlists_cache2") || "null");
    if (!force && cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.items;
    const items = [];
    let path = "/me/playlists?limit=50";
    while (path && items.length < 500) {
      const page = await spotify("GET", path);
      for (const p of page.items || []) if (p) items.push({ name: p.name, uri: p.uri, image: p.images && p.images.length ? p.images[p.images.length - 1].url : "" });
      path = page.next ? page.next.replace(API, "") : null;
    }
    localStorage.setItem("playlists_cache2", JSON.stringify({ at: Date.now(), items }));
    return items;
  }

  // Pick a device to play on: the active one, else the phone, else the first.
  async function pickDevice() {
    const data = await spotify("GET", "/me/player/devices");
    const devices = (data && data.devices) || [];
    if (!devices.length) return null;
    return devices.find((d) => d.is_active)
      || devices.find((d) => d.type === "Smartphone")
      || devices[0];
  }

  async function withDevice(fn) {
    const device = await pickDevice();
    if (!device) {
      say("I can't find a Spotify device. Open the Spotify app for a second, then try again.");
      return;
    }
    await fn(device);
  }

  // ---------- understanding what was said ----------
  function normalize(s) {
    return s.toLowerCase()
      .replace(/[’']/g, "")
      .replace(/[^a-z0-9 ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  // How alike two phrases are, 0 to 1 (word overlap + letter pairs).
  function similarity(a, b) {
    a = normalize(a); b = normalize(b);
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (b.includes(a) || a.includes(b)) return 0.9;
    const pairs = (s) => { const out = []; for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2)); return out; };
    const pa = pairs(a.replace(/ /g, "")), pb = pairs(b.replace(/ /g, ""));
    let hits = 0; const pool = [...pb];
    for (const p of pa) { const i = pool.indexOf(p); if (i >= 0) { hits++; pool.splice(i, 1); } }
    return (2 * hits) / (pa.length + pb.length || 1);
  }

  function parseCommand(raw) {
    const t = normalize(raw).replace(/^(hey |ok |okay )?jarvis /, "").replace(/ please$/, "").replace(/^please /, "");
    if (t === "toggle") return { type: "toggle" };
    if (/^(pause|stop|stop (the )?music|pause (the )?music)$/.test(t)) return { type: "pause" };
    if (/^(resume|continue|unpause|play|keep playing|play music)$/.test(t)) return { type: "resume" };
    if (/^(next|skip|next song|skip (this )?(song|track)|next track)$/.test(t)) return { type: "next" };
    if (/^(previous|back|go back|last song|previous (song|track))$/.test(t)) return { type: "previous" };
    if (/volume up|louder|turn it up/.test(t)) return { type: "volume", delta: 15 };
    if (/volume down|quieter|softer|turn it down/.test(t)) return { type: "volume", delta: -15 };
    if (/whats playing|what is playing|what song is this|whats this song/.test(t)) return { type: "nowplaying" };
    if (/\b(apex|apex legends)\b/.test(t) || /\branked map\b/.test(t)) {
      if (/ranked/.test(t)) return { type: "apex", mode: "ranked" };
      if (/mixtape|ltm|limited/.test(t)) return { type: "apex", mode: "ltm" };
      return { type: "apex", mode: "pubs" };
    }

    const m = t.match(/^(play|start|put on|shuffle|launch)\s+(.+)$/);
    if (m) {
      const shuffle = m[1] === "shuffle" || / on shuffle$| shuffled$/.test(m[2]);
      const name = m[2]
        .replace(/ on shuffle$| shuffled$/, "")
        .replace(/^(up )?(my |the )?/, "")
        .replace(/ (playlist|play list)$/, "")
        .replace(/^(playlist|play list) (called |named )?/, "")
        .trim();
      return { type: "playlist", name, shuffle };
    }
    return { type: "unknown" };
  }

  // ---------- doing it ----------
  async function run(rawText) {
    const text = (rawText || "").trim();
    if (!text) return;
    heardEl.textContent = "“" + text + "”";
    orb.classList.add("thinking");
    try {
      const cmd = parseCommand(text);
      if (cmd.type !== "apex" && cmd.type !== "unknown" && !connected) {
        say(DEMO ? "Music works once Spotify is connected." : "Connect Spotify first, then I can do that.");
        return;
      }
      switch (cmd.type) {
        case "toggle": {
          const st = await spotify("GET", "/me/player");
          if (st && st.is_playing) { await spotify("PUT", "/me/player/pause"); say("Paused."); }
          else { await withDevice((d) => spotify("PUT", "/me/player/play?device_id=" + d.id)); say("Playing."); }
          break;
        }
        case "pause":
          await spotify("PUT", "/me/player/pause");
          say("Paused.");
          break;
        case "resume":
          await withDevice((d) => spotify("PUT", "/me/player/play?device_id=" + d.id));
          say("Resuming.");
          break;
        case "next":
          await spotify("POST", "/me/player/next");
          say("Skipping.");
          break;
        case "previous":
          await spotify("POST", "/me/player/previous");
          say("Going back.");
          break;
        case "volume": {
          const state = await spotify("GET", "/me/player");
          const now = (state && state.device && state.device.volume_percent) ?? 50;
          const next = Math.max(0, Math.min(100, now + cmd.delta));
          await spotify("PUT", "/me/player/volume?volume_percent=" + next);
          say("Volume " + next + ".");
          break;
        }
        case "nowplaying": {
          const cur = await spotify("GET", "/me/player/currently-playing");
          if (cur && cur.item) {
            const artists = (cur.item.artists || []).map((a) => a.name).join(", ");
            say("This is " + cur.item.name + (artists ? " by " + artists : "") + ".");
          } else {
            say("Nothing is playing right now.");
          }
          break;
        }
        case "playlist":
          await playPlaylist(cmd.name, cmd.shuffle);
          break;
        case "apex":
          await answerApex(cmd.mode);
          break;
        default:
          say("Sorry, I didn't catch that. Try “play my gym playlist”.");
      }
    } catch (e) {
      say(friendlyError(e));
    } finally {
      orb.classList.remove("thinking");
      if (connected) setTimeout(refreshMusic, 700);
    }
  }

  async function playPlaylist(name, shuffle) {
    if (!name) { say("Which playlist?"); return; }
    let lists = await getPlaylists();
    let best = bestMatch(name, lists);
    if (!best || best.score < 0.55) {
      lists = await getPlaylists(true); // maybe a new playlist was added
      best = bestMatch(name, lists);
    }
    if (!best || best.score < 0.45) {
      say("I couldn't find a playlist called " + name + ".");
      return;
    }
    await withDevice(async (d) => {
      if (shuffle) {
        try { await spotify("PUT", "/me/player/shuffle?state=true&device_id=" + d.id); } catch (_) {}
      }
      await spotify("PUT", "/me/player/play?device_id=" + d.id, { context_uri: best.item.uri });
      say("Playing " + best.item.name + (shuffle ? " on shuffle." : "."));
    });
  }

  function bestMatch(name, lists) {
    let best = null;
    for (const item of lists) {
      const score = similarity(name, item.name);
      if (!best || score > best.score) best = { item, score };
    }
    return best;
  }

  function friendlyError(e) {
    if (e.status === 404 || e.reason === "NO_ACTIVE_DEVICE") return "Open the Spotify app for a second so I have somewhere to play, then try again.";
    if (e.status === 403 && e.reason === "PREMIUM_REQUIRED") return "This needs Spotify Premium.";
    if (e.status === 403) return "Spotify said no. Make sure your account is added under User Management in the Spotify dashboard.";
    if (e.status === 401) return "Please connect Spotify again.";
    return "Something went wrong: " + e.message;
  }

  // ---------- microphone ----------
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognizer = null;
  let listening = false;

  function startListening() {
    if (!Recognition) {
      say("Voice isn't available here. Tap the text box and use the keyboard's mic button instead.");
      $("text-input").focus();
      return;
    }
    if (listening) { recognizer && recognizer.stop(); return; }
    recognizer = new Recognition();
    recognizer.lang = "en-US";
    recognizer.interimResults = true;
    recognizer.continuous = false;
    recognizer.maxAlternatives = 1;
    let finalText = "";
    recognizer.onstart = () => {
      listening = true;
      orb.classList.add("listening");
      $("orb-label").textContent = "Listening…";
      heardEl.textContent = "";
      replyEl.textContent = "";
    };
    recognizer.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
      }
      heardEl.textContent = "“" + (finalText || interim) + "”";
      if (!finalText) recognizer._lastInterim = interim;
    };
    recognizer.onerror = (ev) => {
      if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
        say("I need microphone permission. You can also type, or use the keyboard's mic button.");
      } else if (ev.error !== "no-speech" && ev.error !== "aborted") {
        say("Voice didn't work (" + ev.error + "). Try the text box instead.");
      }
    };
    recognizer.onend = () => {
      listening = false;
      orb.classList.remove("listening");
      $("orb-label").textContent = "Tap to talk";
      // iOS sometimes ends without marking the result final.
      const text = finalText || recognizer._lastInterim || "";
      if (text) run(text);
    };
    try { recognizer.start(); } catch (e) { say("Couldn't start the mic: " + e.message); }
  }

  // ---------- Apex Legends map rotation ----------
  // The Apex key is pasted once on the phone and kept only on that phone,
  // so it never appears in the public code.
  let APEX_KEY = localStorage.getItem("apex_key") || "";
  const DEMO = new URLSearchParams(location.search).has("demo");
  let apexData = null;      // last response from the API
  let apexFetchedAt = 0;    // when we got it (ms)

  function demoRotation() {
    const now = Math.floor(Date.now() / 1000);
    const slot = (map, code, mins, nextMap, nextCode, extra = {}) => ({
      current: { map, code, end: now + mins * 60, remainingSecs: mins * 60, ...extra },
      next: { map: nextMap, code: nextCode, start: now + mins * 60 },
    });
    return {
      battle_royale: slot("Broken Moon", "broken_moon_rotation", 47, "E-District", "edistrict_rotation"),
      ranked: slot("Olympus", "olympus_rotation", 1093, "Storm Point", "storm_point_rotation"),
      ltm: slot("Skulltown", "skulltown", 12, "Fragment", "fragment", { eventName: "Mixtape" }),
    };
  }

  async function fetchApex() {
    if (DEMO) { apexData = demoRotation(); apexFetchedAt = Date.now(); return apexData; }
    // The key goes in the address (the API's documented way). Sending it as a header
    // makes the browser do an extra security check that this API doesn't answer.
    let res;
    try {
      res = await fetch("https://api.apexlegendsstatus.com/maprotation?version=2&auth=" + encodeURIComponent(APEX_KEY));
    } catch (_) {
      throw new Error("couldn't reach the Apex server (check your internet)");
    }
    const bodyText = await res.text();
    let body = null;
    try { body = JSON.parse(bodyText); } catch (_) {}
    // Errors can come back as JSON or as plain text starting with "Error:".
    const apiError = (body && (body.Error || body.error)) || (!body && /^\s*error/i.test(bodyText) ? bodyText.replace(/^\s*error:?\s*/i, "").slice(0, 120) : "");
    if (res.status === 401 || res.status === 403 || (apiError && /key|auth/i.test(apiError))) {
      localStorage.removeItem("apex_key"); APEX_KEY = "";
      setTimeout(showApexKeyForm, 4000);
      throw new Error("the Apex site says that key isn't valid" + (apiError ? " (" + apiError + ")" : "") + ". Paste your key again.");
    }
    if (res.status === 429) throw new Error("too many requests, try again in a moment");
    if (!res.ok || apiError || !body) throw new Error((apiError || "error " + res.status));
    apexData = body;
    apexFetchedAt = Date.now();
    return apexData;
  }

  // Seconds left on a mode's current map, counting down live.
  function secsLeft(cur) {
    if (!cur) return 0;
    if (cur.end) return Math.max(0, cur.end - Math.floor(Date.now() / 1000));
    const base = Number(cur.remainingSecs || 0);
    return Math.max(0, base - Math.floor((Date.now() - apexFetchedAt) / 1000));
  }

  function formatLeft(secs) {
    const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
    if (d) return d + "d " + h + "h left";
    if (h) return h + "h " + String(m).padStart(2, "0") + "m left";
    return m + "m " + String(s).padStart(2, "0") + "s left";
  }

  function spokenLeft(secs) {
    const h = Math.floor(secs / 3600), m = Math.round((secs % 3600) / 60);
    if (h >= 24) return Math.floor(h / 24) + " days";
    if (h) return h + " hour" + (h > 1 ? "s" : "") + (m ? " and " + m + " minutes" : "");
    return Math.max(1, m) + " minute" + (m === 1 ? "" : "s");
  }

  const APEX_MODES = [
    { key: "battle_royale", label: "PUBS", cls: "" },
    { key: "ranked", label: "RANKED", cls: "ranked" },
    { key: "ltm", label: "MIXTAPE", cls: "ltm" },
  ];

  function renderApex() {
    const box = $("apex-modes");
    if (!apexData) return;
    box.innerHTML = "";
    for (const mode of APEX_MODES) {
      const m = apexData[mode.key];
      if (!m || !m.current || !m.current.map) continue;
      const card = document.createElement("div");
      card.className = "map-card";
      if (m.current.asset) card.style.backgroundImage = "url('" + encodeURI(m.current.asset) + "')";
      const tag = mode.key === "ltm" && m.current.eventName ? m.current.eventName.toUpperCase() : mode.label;
      card.innerHTML =
        '<div class="map-body">' +
          '<span class="mode-tag ' + mode.cls + '"></span>' +
          '<span class="map-name"></span>' +
          '<span class="map-timer" data-mode="' + mode.key + '"></span>' +
          '<span class="map-next"></span>' +
        "</div>";
      card.querySelector(".mode-tag").textContent = tag;
      card.querySelector(".map-name").textContent = m.current.map;
      card.querySelector(".map-next").textContent = m.next && m.next.map ? "Next: " + m.next.map : "";
      box.appendChild(card);
    }
    tickApex();
  }

  let apexRefreshing = false;
  function tickApex() {
    if (!apexData) return;
    let expired = false;
    document.querySelectorAll(".map-timer").forEach((el) => {
      const left = secsLeft(apexData[el.dataset.mode].current);
      el.textContent = "⏱ " + formatLeft(left);
      if (left === 0) expired = true;
    });
    // A map just rotated: fetch the new rotation (at most once a minute).
    if (expired && !apexRefreshing && Date.now() - apexFetchedAt > 60 * 1000) loadApex();
  }

  async function loadApex() {
    apexRefreshing = true;
    try {
      await fetchApex();
      renderApex();
    } catch (e) {
      $("apex-modes").innerHTML = '<p class="hint"></p>';
      $("apex-modes").firstChild.textContent = "Couldn't load Apex maps: " + e.message;
    } finally {
      apexRefreshing = false;
    }
  }

  async function answerApex(which) {
    if (!DEMO && !APEX_KEY) { say("I need an Apex API key before I can check the maps."); return; }
    if (!apexData || Date.now() - apexFetchedAt > 5 * 60 * 1000) await loadApex();
    if (!apexData) { say("I need an Apex API key before I can check the maps."); return; }
    const mode = which === "ranked" ? "ranked" : which === "ltm" ? "ltm" : "battle_royale";
    const m = apexData[mode];
    if (!m || !m.current) { say("I couldn't find that Apex mode."); return; }
    const name = mode === "ranked" ? "Ranked" : mode === "ltm" ? (m.current.eventName || "Mixtape") : "Pubs";
    const left = spokenLeft(secsLeft(m.current));
    let line = name + " is on " + m.current.map + " for " + left + ".";
    if (m.next && m.next.map) line += " Next up is " + m.next.map + ".";
    say(line);
    switchTab("apex");
  }

  function showApexKeyForm() {
    const box = $("apex-modes");
    box.innerHTML =
      '<form class="text-form" id="apex-key-form">' +
        '<input id="apex-key-input" type="password" placeholder="Paste your Apex API key" autocomplete="off">' +
        '<button type="submit" aria-label="Save">✓</button>' +
      '</form>' +
      '<p class="hint">Saved only on this phone. You only do this once.</p>';
    $("apex-key-form").onsubmit = (e) => {
      e.preventDefault();
      const key = $("apex-key-input").value.trim();
      if (!key) return;
      localStorage.setItem("apex_key", key);
      APEX_KEY = key;
      initApex();
    };
  }

  let apexStarted = false;
  function initApex() {
    renderMeta();
    $("apex-refresh").onclick = loadApex;
    if (!DEMO && !APEX_KEY) { showApexKeyForm(); return; }
    loadApex();
    if (apexStarted) return;
    apexStarted = true;
    setInterval(tickApex, 1000);
    // Refresh when you come back to the app.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && Date.now() - apexFetchedAt > 60 * 1000) loadApex();
    });
  }

  // ---------- Music tab ----------
  function renderPlaylists(lists) {
    const grid = $("playlist-grid");
    grid.innerHTML = "";
    if (!lists.length) {
      grid.innerHTML = '<p class="hint"></p>';
      grid.firstChild.textContent = connected ? "No playlists found." : "Connect Spotify to see your playlists.";
      return;
    }
    for (const pl of lists.slice(0, 8)) {
      const b = document.createElement("button");
      b.className = "pl";
      b.innerHTML = '<span class="pl-img"></span><span class="pl-name"></span>';
      if (pl.image) b.querySelector(".pl-img").style.backgroundImage = "url('" + encodeURI(pl.image) + "')";
      b.querySelector(".pl-name").textContent = pl.name;
      b.onclick = () => run("play " + pl.name);
      grid.appendChild(b);
    }
  }

  function renderNowPlaying(item) {
    $("np-title").textContent = item ? item.name : "Nothing playing";
    $("np-artist").textContent = item ? (item.artists || []).map((a) => a.name).join(", ") : "Open Spotify and pick something";
    const art = $("np-art");
    const img = item && item.album && item.album.images && item.album.images.length ? item.album.images[item.album.images.length > 1 ? 1 : 0].url : "";
    art.style.backgroundImage = img ? "url('" + encodeURI(img) + "')" : "";
    art.textContent = img ? "" : "♫";
  }

  async function refreshMusic() {
    if (DEMO) {
      renderNowPlaying({ name: "Blinding Lights", artists: [{ name: "The Weeknd" }] });
      renderPlaylists([{ name: "Gym" }, { name: "Chill Vibes" }, { name: "Road Trip" }, { name: "Late Night" }]);
      return;
    }
    if (!connected) return;
    try {
      const cur = await spotify("GET", "/me/player/currently-playing");
      renderNowPlaying(cur && cur.item);
    } catch (_) {}
    try { renderPlaylists(await getPlaylists()); } catch (_) {}
  }

  // ---------- Apex meta (snapshot from meta.js) ----------
  function renderMeta() {
    const meta = window.APEX_META;
    const box = $("meta-box");
    if (!meta) return;
    box.innerHTML = "";
    const card = (title, note) => {
      const c = document.createElement("div");
      c.className = "meta-card";
      c.innerHTML = '<div class="meta-head"><span class="meta-title"></span><span class="meta-note"></span></div>';
      c.querySelector(".meta-title").textContent = title;
      c.querySelector(".meta-note").textContent = note || "";
      box.appendChild(c);
      return c;
    };
    const src = (c, text) => { const p = document.createElement("p"); p.className = "meta-src"; p.textContent = text; c.appendChild(p); };

    // Pro team comps
    const pro = card("Pro team comps", "ALGS");
    if (meta.proComps && meta.proComps.length) {
      for (const comp of meta.proComps) {
        const row = document.createElement("div");
        row.className = "weapon-list";
        row.innerHTML = '<span class="meta-note"></span>';
        row.firstChild.textContent = comp.team + ":";
        for (const l of comp.legends) { const w = document.createElement("span"); w.className = "weapon"; w.textContent = l; row.appendChild(w); }
        pro.appendChild(row);
      }
    } else {
      const p = document.createElement("p");
      p.className = "meta-empty";
      p.textContent = "No pro matches reported yet this season. This fills in once ALGS Year 6 games are played.";
      pro.appendChild(p);
    }

    const tl = meta.topLegends;
    if (tl) {
      const c = card(tl.title, tl.note);
      const max = Math.max(...tl.items.map((i) => i.pct));
      for (const it of tl.items) {
        const r = document.createElement("div");
        r.className = "bar-row";
        r.innerHTML = '<span></span><div class="bar"><span></span></div><span class="bar-pct"></span>';
        r.children[0].textContent = it.name;
        r.querySelector(".bar span").style.width = (it.pct / max * 100) + "%";
        r.children[2].textContent = it.pct + "%";
        c.appendChild(r);
      }
      src(c, "Source: " + tl.source + " · " + meta.season);
    }

    const tw = meta.topWeapons;
    if (tw) {
      const c = card(tw.title, tw.note);
      const list = document.createElement("div");
      list.className = "weapon-list";
      for (const w of tw.items) { const s = document.createElement("span"); s.className = "weapon"; s.textContent = w; list.appendChild(s); }
      c.appendChild(list);
      src(c, "Source: " + tw.source + " · updated " + meta.updated);
    }
  }

  // ---------- start up ----------
  async function init() {
    const hr = new Date().getHours();
    $("greet-time").textContent = hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";

    document.querySelectorAll(".tabbtn").forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
    document.querySelectorAll("[data-cmd]").forEach((b) => { b.onclick = () => run(b.dataset.cmd); });
    document.querySelectorAll("[data-say]").forEach((b) => { b.onclick = () => run(b.dataset.say); });
    $("login-btn").onclick = login;
    $("logout-btn").onclick = logout;
    orb.onclick = startListening;
    $("text-form").onsubmit = (e) => {
      e.preventDefault();
      const input = $("text-input");
      const text = input.value;
      input.value = "";
      input.blur();
      run(text);
    };

    initApex();

    if (DEMO) {
      // Preview mode: sample data, no accounts needed. #music / #apex / #ask pick what to show.
      setConnected(true);
      connected = false;
      $("login-box").hidden = true;
      setStatus("Preview", "ok");
      const h = location.hash.slice(1);
      if (h === "music" || h === "apex") switchTab(h);
      if (h === "ask") setTimeout(() => { switchTab("jarvis"); heardEl.textContent = "“Play my gym playlist”"; replyEl.textContent = "Playing Gym on your iPhone."; }, 200);
      return;
    }

    if (!CLIENT_ID || CLIENT_ID === "PASTE_CLIENT_ID_HERE") {
      setConnected(false);
      $("login-btn").disabled = true;
      setStatus("Setup needed", "error");
      return;
    }

    try {
      await handleRedirect();
    } catch (e) {
      setStatus(e.message, "error");
    }

    let token = null;
    try { token = await getToken(); } catch (_) { token = null; }
    if (!token) {
      setConnected(false);
      if (!statusEl.classList.contains("error")) setStatus("Spotify not connected");
      return;
    }
    setConnected(true);
    setStatus("Spotify connected", "ok");
    getPlaylists().catch(() => {}); // warm up the playlist list
  }

  init();
})();
