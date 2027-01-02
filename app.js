// Jarvis: voice control for Spotify.
// Flow: tap mic -> speech to text -> understand command -> Spotify Web API.
(() => {
  "use strict";

  // Preview links (?demo) get their own throwaway storage, so sample data can
  // never overwrite the real lists, XP or moods saved on this phone.
  const localStorage = new URLSearchParams(location.search).has("demo") ? memoryStorage() : window.localStorage;
  function memoryStorage() {
    const m = new Map();
    return {
      get length() { return m.size; },
      key: (i) => [...m.keys()][i] ?? null,
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => { m.set(k, String(v)); },
      removeItem: (k) => { m.delete(k); },
      clear: () => m.clear(),
    };
  }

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
    "playlist-modify-private",
    "playlist-modify-public",
  ].join(" ");
  const API = "https://api.spotify.com/v1";

  // ---------- small helpers ----------
  const $ = (id) => document.getElementById(id);
  // Version name: build 22 shows as 1.022 
  const verLabel = () => { const n = Number(window.JARVIS_VERSION || 0); return n >= 22 ? "1." + String(n).padStart(3, "0") : String(n || "?"); };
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
    if (name !== currentTab) tabFx();
    currentTab = name;
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + name));
    document.querySelectorAll(".tabbtn").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    window.scrollTo(0, 0);
    document.body.classList.toggle("music-mode", name === "music");
    $("ix-open").classList.toggle("active", ["lists","shop","subs","ai","lab"].includes(name));
    if (name === "apex" && apexPane==="intel") intelDraw();
    if (name === "music") { refreshMusic(); renderAddSongs(); }
    if (name === "today") { loadToday(); renderQuote(); try { markQuoteRead(); } catch (_) {} }
    if (name === "lists") switchListPane(listPane);
    if (name === "lab") renderLab();
    if (name === "shop") renderShop();
    if (name === "subs") renderSubs();
    if (name === "ai") openAiTab();
  }

  // v1.026: lens blink (Red Rain) / screen flicker (Batcomputer) when changing tabs.
  function tabFx() {
    const th = document.documentElement.dataset.theme;
    if (th !== "noir" && th !== "bat") return;
    if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let fx = document.getElementById("tab-fx");
    if (!fx) { fx = document.createElement("div"); fx.id = "tab-fx"; fx.setAttribute("aria-hidden", "true"); document.body.appendChild(fx); }
    fx.className = ""; void fx.offsetWidth; fx.className = th === "noir" ? "blink" : "flicker";
  }
  let cachedVoice = null;
  function pickVoice() {
    if (cachedVoice) return cachedVoice;
    const voices = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
    const gb = voices.filter((x) => /en[-_]GB/i.test(x.lang));
    cachedVoice = gb.find((x) => /daniel|arthur|oliver|george|male/i.test(x.name)) || gb[0] || null;
    return cachedVoice;
  }
  if (window.speechSynthesis) speechSynthesis.onvoiceschanged = () => { cachedVoice = null; pickVoice(); };

  // ---------- Jarvis feel: sounds, typing, orb states ----------
  // Small original UI sounds made in code (no recordings). Quiet, and the
  // iPhone silent switch still mutes them.
  // Opening or resuming Jarvis must not claim the phone's audio session.
  // Allow effect sounds only after interaction outside the startup screen.
  let effectsReady = false;
  function enableEffects(event) {
    if (event.isTrusted && !document.hidden && !event.target?.closest?.("#boot")) effectsReady = true;
  }
  document.addEventListener("click", enableEffects, true);
  document.addEventListener("keydown", enableEffects, true);
  document.addEventListener("visibilitychange", () => { effectsReady = false; });
  window.addEventListener("pagehide", () => { effectsReady = false; });

  let actx = null;
  function blip(kind) {
    if (!effectsReady || document.hidden) return;
    if (localStorage.getItem("sounds") === "off") return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === "suspended") actx.resume();
      const notes = { tap: [880], listen: [660, 990], done: [990, 1320], error: [440, 330], xp: [1320, 1760], badge: [784, 988, 1175, 1568], level: [523, 659, 784, 1047, 1319] }[kind] || [880];
      notes.forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain();
        const t = actx.currentTime + i * 0.09;
        o.type = "sine"; o.frequency.setValueAtTime(f, t);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.06, t + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        o.connect(g).connect(actx.destination); o.start(t); o.stop(t + 0.18);
      });
    } catch (_) {}
  }

  let typeTimer = null;
  function typeOut(el, text) {
    clearInterval(typeTimer);
    el.textContent = "";
    el.classList.add("typing");
    let i = 0;
    typeTimer = setInterval(() => {
      i += 2;
      el.textContent = text.slice(0, i);
      if (i >= text.length) { clearInterval(typeTimer); el.classList.remove("typing"); }
    }, 22);
  }

  function orbState(state) {
    ["listening", "thinking", "speaking"].forEach((c) => orb.classList.toggle(c, c === state));
    const label = { listening: "Listening…", thinking: "Working on it…", speaking: "Speaking" }[state] || "Tap to talk";
    const el = $("orb-label"); if (el) el.textContent = label;
    const ns = $("nb-status"); if (ns) ns.textContent = { listening: "RECORDING", thinking: "IDENTIFYING…", speaking: "LOGGED" }[state] || "TAP TO REPORT";
    const bs = $("bc-status"); if (bs) bs.textContent = { listening: "VOICE PRINT: RECORDING", thinking: "SEARCHING DATABASE…", speaking: "TRANSMITTING" }[state] || "STANDBY · TAP TO TALK";
  }

  // A polite, varied opener for things Jarvis actually does.
  let pendingAck = false;
  const ACKS = ["Right away.", "Of course.", "Certainly.", "On it.", "Done.", "As you wish.", "Very good."];
  // v1.024: in the Batman themes the assistant becomes an Alfred-style butler (original lines).
  const ALFRED_ACKS = ["Very good.", "Consider it done.", "Already seen to.", "Right away.", "As you like.", "Of course."];
  const isAlfred = () => /^(bat|noir)$/.test(document.documentElement.dataset.theme || "");
  function withAck(text) {
    if (!pendingAck) return text;
    pendingAck = false;
    if (/^(sorry|connect|open|this needs|spotify said|please|something went wrong|i couldn|which|music works)/i.test(text)) return text;
    const A = isAlfred() ? ALFRED_ACKS : ACKS;
    return A[Math.floor(Math.random() * A.length)] + " " + text;
  }

  // Alfred hands jobs to the computer: Alfred's line, then the computer's reply in a flatter voice.
  const ALFRED_ASKS = ["Computer, if you would.", "Computer, see to it.", "Computer, take care of that, please.", "I'll have the computer handle it.", "Computer, make it so."];
  function computerVoice() {
    const voices = (window.speechSynthesis && speechSynthesis.getVoices()) || [], mine = pickVoice();
    const en = voices.filter((x) => /^en/i.test(x.lang) && x !== mine);
    return en.find((x) => /fred|samantha|karen|moira|rishi|tessa|en[-_]US/i.test(x.name + " " + x.lang)) || en[0] || mine;
  }
  function speakParts(parts) {
    if (!("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    parts.forEach(([text, who], i) => {
      const u = new SpeechSynthesisUtterance(text);
      const v = who === "computer" ? computerVoice() : pickVoice();
      if (v) u.voice = v;
      u.lang = v ? v.lang : "en-GB";
      const alf = isAlfred();
      u.rate = who === "computer" ? 1.08 : alf ? 0.94 : 1.0;
      u.pitch = who === "computer" ? 1.15 : alf ? 0.86 : 0.95;
      if (i === 0) u.onstart = () => orbState("speaking");
      u.onboundary = () => { orb.classList.remove("word"); void orb.offsetWidth; orb.classList.add("word"); };
      if (i === parts.length - 1) u.onend = u.onerror = () => { if (orb.classList.contains("speaking")) orbState(null); };
      speechSynthesis.speak(u);
    });
  }
  function say(text) {
    let parts;
    if (isAlfred() && pendingAck && !/^(sorry|connect|open|this needs|spotify said|please|something went wrong|i couldn|which|music works)/i.test(text)) {
      pendingAck = false;
      const lead = pick(["Very good.", "Right away.", "Of course.", "As you like."]) + " " + pick(ALFRED_ASKS);
      parts = [[lead, "alfred"], [text, "computer"]];
      typeOut(replyEl, "ALFRED: " + lead + "\nCOMPUTER: " + text);
      const tag = $("bc-status") , ns = $("nb-status");
      if (tag) tag.textContent = "REQUEST FROM ALFRED: EXECUTING";
      if (ns) ns.textContent = "ALFRED'S REQUEST";
    } else {
      text = withAck(text);
      parts = [[text, "alfred"]];
      typeOut(replyEl, text);
    }
    const shown = parts.map((p) => p[0]).join(" ");
    if (currentTab !== "jarvis") toast(shown);
    blip(/^(sorry|something went wrong|voice didn|i couldn)/i.test(shown) ? "error" : "done");
    try { speakParts(parts); } catch (_) { /* speaking out loud is optional */ }
  }

  // Show a line without speaking it. Used while the app opens, so opening is never read aloud.
  function showQuietly(text) {
    typeOut(replyEl, text);
    if (currentTab !== "jarvis") toast(text);
  }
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
    if (data.scope) localStorage.setItem("sp_scope", data.scope);
  }

  async function tokenRequest(body) {
    const res = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(data.error_description || data.error || "Token request failed");
      err.signedOut = data.error === "invalid_grant"; // Spotify ended this sign-in
      throw err;
    }
    saveTokens(data);
  }

  async function handleRedirect() {
    const params = new URLSearchParams(location.search);
    if (!params.has("code") && !params.has("error")) return;
    // Clean the address bar either way.
    history.replaceState({}, "", REDIRECT_URI);
    if (params.get("error")) throw new Error("Spotify login was cancelled (" + params.get("error") + ")");
    const expected = localStorage.getItem("pkce_state");
    if (!expected || params.get("state") !== expected) throw new Error("Login check failed, please try again");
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

  // Spotify swaps the refresh token each time it's used, so only one refresh may
  // run at once. Everyone else waits for that one.
  let refreshing = null;
  function refreshToken(refresh) {
    refreshing = refreshing || tokenRequest({ client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: refresh })
      .catch((e) => { if (e.signedOut) logout(); throw e; })
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  async function getToken() {
    const expiresAt = Number(localStorage.getItem("expires_at") || 0);
    if (Date.now() < expiresAt) return localStorage.getItem("access_token");
    const refresh = localStorage.getItem("refresh_token");
    if (!refresh) return null;
    await refreshToken(refresh);
    return localStorage.getItem("access_token");
  }

  function logout() {
    for (const k of ["access_token", "refresh_token", "expires_at", "playlists_cache4", "sp_scope", "sp_me"]) localStorage.removeItem(k);
    setConnected(false);
    setStatus("Spotify not connected");
    renderPlaylists([]);
  }

  // ---------- Spotify API ----------
  async function spotify(method, path, body, retried = false) {
    const token = await getToken();
    if (!token) { logout(); throw new Error("Please connect Spotify again"); }
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204 || res.status === 202) return null;
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { /* player commands sometimes answer in plain text */ }
    if (res.status === 401 && !retried) { // sign-in went stale early: renew it once and try again
      localStorage.setItem("expires_at", "0");
      return spotify(method, path, body, true);
    }
    if (!res.ok) {
      const err = new Error((data && data.error && data.error.message) || "Spotify error " + res.status);
      err.status = res.status;
      err.reason = data && data.error && data.error.reason;
      throw err;
    }
    return data;
  }

  async function getPlaylists(force = false) {
    const cached = JSON.parse(localStorage.getItem("playlists_cache4") || "null");
    if (!force && cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.items;
    const items = [];
    let path = "/me/playlists?limit=50";
    while (path && items.length < 500) {
      const page = await spotify("GET", path);
      for (const p of page.items || []) if (p) items.push({ id: p.id, name: p.name, uri: p.uri, image: p.images && p.images.length ? p.images[p.images.length - 1].url : "", owner: p.owner && p.owner.id, collab: !!p.collaborative });
      path = page.next ? page.next.replace(API, "") : null;
    }
    localStorage.setItem("playlists_cache4", JSON.stringify({ at: Date.now(), items }));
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

  // Player commands that recover when Spotify "forgets" the device
  // (the iPhone puts the Spotify app to sleep and Spotify answers 404 "no active device").
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function player(method, path) {
    try { return await spotify(method, path); }
    catch (e) {
      if (e.status >= 500) { await wait(500); return spotify(method, path); }
      if (e.status !== 404 && e.reason !== "NO_ACTIVE_DEVICE") throw e;
      const d = await pickDevice();
      if (!d) throw e;
      if (!d.is_active) { try { await spotify("PUT", "/me/player", { device_ids: [d.id], play: false }); await wait(700); } catch (_) {} }
      return spotify(method, path + (path.includes("?") ? "&" : "?") + "device_id=" + encodeURIComponent(d.id));
    }
  }
  // Fast-forward / rewind. Returns the new position, or null if nothing is playing.
  async function seekTo(deltaMs, absMs) {
    const st = await spotify("GET", "/me/player");
    if (!st || !st.item) return null;
    const dur = st.item.duration_ms || 0;
    let pos = absMs != null ? absMs : (st.progress_ms || 0) + deltaMs;
    pos = Math.round(Math.max(0, Math.min(Math.max(0, dur - 1500), pos)));
    await player("PUT", "/me/player/seek?position_ms=" + pos);
    lastState = Object.assign({}, st, { progress_ms: pos });
    setPlayerUI(lastState);
    return pos;
  }
  const NUMW = { a: 1, an: 1, one: 1, two: 2, three: 3, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, "forty five": 45, fifty: 50, sixty: 60, ninety: 90 };
  function spokenSeconds(n, unit) {
    const v = /^\d+$/.test(n) ? Number(n) : NUMW[n];
    if (!v) return null;
    return /^min/.test(unit) ? v * 60 : v;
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
    const t = normalize(raw).replace(/^(hey |ok |okay )?(jarvis|alfred) /, "").replace(/ please$/, "").replace(/^please /, "");
    if (t === "toggle") return { type: "toggle" };
    const alias = getAliases()[t];
    if (alias && normalize(alias) !== t) return parseCommand(alias);
    const fm = t.match(/^(?:focus|focus mode|start focus|start a focus session)(?: for (\d+) ?(?:minutes?|mins?))?$/);
    if (fm) return { type: "focus", mins: fm[1] ? +fm[1] : 25 };
    if (/^(stop focus|end focus|cancel focus)$/.test(t)) return { type: "focus", mins: 0 };
    if (/^(weekly report|my week|how was my week|week in review)$/.test(t)) return { type: "weekly" };
    if (/^(open (the )?lab|the lab|lab)$/.test(t)) return { type: "lab" };
    const sn = subNoteCommand(raw);
    if (sn) return { type: "subs", note: sn };
    if (/\b(subscriptions?|subs)\b/.test(t) && !/^(play|shuffle|put on|remind|note|take a note|make a note|write down)\b|\b(list|to ?do)$/.test(t)) return { type: "subs",
      kind: /^(add|new|track)\b/.test(t) ? "add" : /\b(next|renew\w*|due|coming up|this week|soon)\b/.test(t) ? "next" : /\b(how much|how many|cost|spend|spending|pay|paying|total|what|whats)\b/.test(t) ? "sum" : "open" };
    if (/^whats? (is )?(renews|renewing)( next| this week| soon)?$/.test(t)) return { type: "subs", kind: "next" };
    if (/^(open|show|go to) (my |the )?(shop|store)( tab)?$/.test(t)) return { type: "shop", kind: "open" };
    if (/\b(last|latest|most recent) sale\b/.test(t)) return { type: "shop", kind: "last" };
    if (!/^(play|shuffle|put on|add|remind|note)\b/.test(t) && /\b(my )?(sales|gumroad|shop|store|planner sales)\b/.test(t) && /\b(how|any|whats|what|check|show|my|report|update|today|money|made)\b/.test(t)) return { type: "shop", kind: /refresh|update|check/.test(t) ? "refresh" : "sum" };
    if (/^(how much (money )?(did i|have i) (make|made)|did i (make|get) (any )?(money|sales))( today)?$/.test(t)) return { type: "shop", kind: "sum" };
    if (/^(i ate|i just ate|just ate|i(ve| have) eaten|i had (some )?(breakfast|lunch|dinner|food|a meal|a snack))$/.test(t)) return { type: "meal", log: true };
    if (/^(have i eaten( today)?|did i eat( today)?)$/.test(t)) return { type: "meal", log: false };
    if (/^(suit up|time to suit up|lets suit up)$/.test(t)) return { type: "suitup" };
    if (/^((open |enter |show me )?(the )?(bat ?cave|cave)|go to the (bat ?cave|cave))$/.test(t)) return { type: "cave" };
    if (/^((show |open )?(me )?(the |my )?(city )?map|show me the city|(open )?crime map)$/.test(t)) return { type: "citymap" };
    if (/^((show |open |read )?(me )?(the |my |alfreds )?(journal|diary|notebook)( entry)?|what did i do (today|yesterday)|how was my day)$/.test(t)) return { type: "journal" };
    if (/^((show |open )?(the |my |todays |daily )?(cipher|code|puzzle)( of the day)?|(any|whats the) (cipher|puzzle)( today)?)$/.test(t)) return { type: "cipher" };
    if (/^(any advice|alfreds? (advice|note)|what would alfred say|what do you think i should do( now)?)$/.test(t)) return { type: "alfred" };
    if (/^(batcomputer|bat computer|batcave|bat cave)( mode| theme| on)?$|^(switch|change|go) to (the )?(batcomputer|bat computer|batcave)( mode| theme)?$/.test(t)) return { type: "theme", id: "bat" };
    let thm = t.match(/^(?:(?:switch|change|go|set) (?:to |the )?(?:theme (?:to )?)?)?(?:the )?(jarvis|classic|normal|default|night ops|night|desert)(?: mode| theme| look)$|^(?:(?:change|switch|set) (?:the )?)?theme (?:to )?(?:the )?(jarvis|classic|normal|night ops|night|desert|batcomputer|bat computer)$/);
    if (thm) { const w = thm[1] || thm[2]; return { type: "theme", id: /night/.test(w) ? "night" : /desert/.test(w) ? "desert" : /bat/.test(w) ? "bat" : "jarvis" }; }
    if (/^((switch|change|go) to )?(the )?(noir|detective|rain|red rain|batman|the batman|bat signal|lens cam)( mode| theme| look)?$/.test(t) && !/^(rain)$/.test(t)) return { type: "theme", id: "noir" };
    if (/^(change|switch) (the )?(theme|look|colou?rs?)$|^(themes|show themes|what themes (are there|do you have))$/.test(t)) return { type: "theme", id: "" };
    if (/^(update|sync|send to|refresh) (my |the )?(home screen )?widget$/.test(t)) return { type: "widget" };
    if (/^(what level am i|whats my level|my level|my xp|how much xp|(show )?(my )?(achievements|badges|rank card)|service record|level)$/.test(t)) return { type: "rank" };
    if (/^(breathe|breathing|lets breathe|breathing exercise|help me (calm down|relax|breathe)|i need to (calm down|relax|breathe)|calm me down)$/.test(t)) return { type: "breathe" };
    let mm = t.match(/^(?:log my mood(?: as)?|my mood is|mood|today was|i feel|im feeling|i am feeling|feeling)\s+(.+)$/);
    if (mm) { const hit = /not (too |that |so )?(bad|terrible|awful)/.test(mm[1]) ? [0, 3] : /not (too |that |so )?(good|great)/.test(mm[1]) ? [0, 2] : MOOD_WORDS.find(([re]) => re.test(mm[1])); if (hit) return { type: "mood", v: hit[1] }; }
    if (/^(mood|mood check ?in|log my mood|check in my mood|how was my week mood|my mood( this week)?)$/.test(t)) return { type: "mood", v: 0 };
    let cdm = t.match(/^(?:how (?:long|many days) (?:until|till|til|to)|days (?:until|till|to)|countdown (?:to|for))\s+(.+)$/);
    if (cdm) return { type: "countdown", what: cdm[1].replace(/^(my|the) /, "") };
    if (/^(countdowns|my countdowns|whats coming up|show (my )?countdowns)$/.test(t)) return { type: "countdown", what: "" };
    if (/^(another quote|another one from marcus|more marcus)$/.test(t)) return { type: "quote", another: true };
    if (/^((give me |read me |tell me |say |show me )?(a |todays |the |my |the daily |a daily )?(daily |stoic |philosophy |marcus )?quote( of the day| for (the|to)day)?|(a |some )?marcus( aurelius)?( quote)?|what would marcus (aurelius )?say|thought for the day|(give me |share )?some (wisdom|philosophy|stoicism))$/.test(t)) return { type: "quote" };
    if (/^((open |show )?(my )?(privacy|privacy panel|backup|back up)( panel| my data)?|what do you (know|store|save) about me|whats saved)$/.test(t)) return { type: "privacy" };
    if (/^(whats|what is|show|read) (my |todays |the )?(daily )?challenge|^(daily )?challenge$|whats today'?s challenge/.test(t)) return { type: "challenge" };
    if (/^(challenge (done|complete|completed)|i (did|finished|completed) (the |my |todays )?challenge|done with (the |my )?challenge)$/.test(t)) return { type: "challengedone" };
    if (/^(what|which) chores|^(my |todays )?chores$|chores (today|for today)|what should i clean/.test(t)) return { type: "challenge" };
    let chm = t.match(/^(?:i )?(?:did|finished|done with|cleaned|took out|made|wiped|emptied|watered|folded|swept|unloaded|loaded|fed|vacuumed|sorted|changed|put away|tidied|cleared|started|threw out) (?:the |my )?(.+)$/);
    if (chm && choreByWords(t) >= 0) return { type: "choredone", text: t };
    if (/ (done|finished)$/.test(t) && choreByWords(t.replace(/ (done|finished)$/, "")) >= 0) return { type: "choredone", text: t.replace(/ (done|finished)$/, "") };
    if (/(rp|ranked) (trend|chart|tracker|progress|this week|history)|how(s| is) my (rp|ranked)|my rp (this week|trend)/.test(t)) return { type: "rptrend" };
    if (/patch notes|new patch|latest patch|any (new )?(patch|update)s?|apex (patch|update)/.test(t)) return { type: "patch" };
    if (/^(what have you learned|what did you learn|what do you know about me|what have you learnt)( about me)?$/.test(t)) return { type: "learned" };
    if (/^(forget (everything|what you learned|what youve learned|me)|reset (your )?(memory|learning))$/.test(t)) return { type: "forget" };
    const cm = t.match(/^(?:call me|my name is|my names) (.+)$/);
    if (cm) return { type: "callme", name: cm[1] };
    // v13 commands
    let pm = t.match(/^(?:activate |initiate |engage |start |run )?(?:the )?(.+?) protocol$/);
    if (pm) return { type: "protocol", name: pm[1] };
    if (/^(good ?night|goodnight jarvis|im going to (bed|sleep)|night night)( jarvis)?$/.test(t)) return { type: "goodnight" };
    let sm = t.match(/(?:stop|pause|turn off) (?:the )?music in (\d+|an?|one|half an?) ?(hour|hours|minute|minutes|mins?)|sleep timer (?:for )?(\d+|an?|one) ?(hour|hours|minute|minutes|mins?)/);
    if (sm) { const n = sm[1] || sm[3], u = sm[2] || sm[4]; let v = /^\d+$/.test(n) ? +n : /half/.test(n) ? 0.5 : 1; if (/hour/.test(u)) v *= 60; return { type: "sleep", mins: Math.round(v) }; }
    if (/(cancel|stop|turn off) (the )?sleep timer/.test(t)) return { type: "sleep", mins: 0 };
    if (/(whos|who is|anyone|is my squad|squad) (online|on|playing)|squad status|squad check|scan for (my )?squad/.test(t)) return { type: "squad" };
    let hm = t.match(/^(?:i )?(?:went to the|went to|did (?:my )?|finished (?:my )?|log |check off |mark |done with (?:my )?)(.+?)(?: done| as done| today)?$/);
    if (hm && (getHabits().some((h) => similarity(hm[1], h.name) > 0.6) || /^(i )?(went to|did my|finished my|log )/.test(t))) return { type: "habit", name: hm[1] };
    if (/^log (water|gym|sleep|stretch|workout|reading)$/.test(t)) return { type: "habit", name: t.slice(4) };
    const chat = smallTalk(t);
    if (chat !== undefined) return { type: "chat", line: chat };
    if (/^(its )?(game time|gaming mode|game mode|lets play|time to game|lets game)$/.test(t)) return { type: "gametime" };
    const gp = t.match(/^set (?:my )?game(?:ing)? playlist (?:to|as) (.+)$/);
    if (gp) return { type: "setgame", name: gp[1] };
    // Songs into a playlist ("add goosebumps to Coding Vibe Mix") before to-do adds
    const sa = parseSongAdd(raw); if (sa) return sa;
    // "Undo" goes to whichever happened last: a delete or a song add.
    if (/^(undo|undo that|undo (the |that )?delete|undelete( that)?|bring (it|that) back|put (it|that) back)$/.test(t) && lastDeleted() && !(lastSongAdd && lastSongAdd.at > lastDeleted().at)) return { type: "listundo" };
    if (/^(undo that|undo|undo the last song|remove that song|take that off)$/.test(t) && lastSongAdd) return { type: "plundo" };
    // Lists
    let lm = t.match(/^(?:add|put) (.+?) (?:to|on) (?:my |the )?(?:to ?do|to do|todo|list|to ?do list|to do list|todo list|shopping list)$/);
    if (lm) return { type: "listadd", kind: "todo", text: lm[1] };
    lm = t.match(/^remind me (?:to |about )?(.+)$/);
    if (lm) return { type: "listadd", kind: "remind", text: lm[1] };
    lm = t.match(/^(?:take a note|make a note|note|write down)(?: that)? (.+)$/);
    if (lm) return { type: "listadd", kind: "notes", text: lm[1] };
    if (/whats on my (list|to ?do|to do)|what is on my (list|to ?do)|read (me )?my (list|to ?dos?|to do list)|my to ?do list/.test(t)) return { type: "listread" };
    // Jarvis extras
    if (/^(status( report)?|system status|diagnostics|run diagnostics|systems check|system check|how are you|how are you doing|hows it going)$/.test(t)) return { type: "status" };
    if (/(mission|ranked) (briefing|brief|check|prep)|brief me for ranked|prep (me )?for ranked|ready for ranked|before ranked/.test(t)) return { type: "mission" };
    // Today
    if (/^(brief me|briefing|morning briefing|daily briefing|good morning|whats my day( like)?|how does my day look|whats today( like)?)$/.test(t)) return { type: "brief" };
    if (/\b(storm|weather|wind|severe) alerts?\b|\bany alerts\b/.test(t)) return { type: "weather", kind: "alerts" };
    if (/\b(weather|temperature|forecast)\b|how (hot|cold|warm) is it|is it (windy|raining|going to rain|cold|hot)/.test(t)) return { type: "weather", kind: "now" };
    if (/\b(ai|a i|artificial intelligence)\b/.test(t) && /\b(news|new|happening|headlines|update|updates)\b/.test(t)) {
      return { type: "ainews", topic: aiTopicFromWords(t) };
    }
    if (/^((any|open|show me|read( me)?|whats the) )?(new |latest )?(anthropic|claude) (news|headlines|updates?)$|^whats new (with|at|from|in) (anthropic|claude)$/.test(t)) return { type: "ainews", topic: "anthropic" };
    if (/^((open|show|show me|whats the|read|read me) )?(the |my )?(ai|a i) (tab|safety|rules|regulations?|laws?|policy|models|progress|watch)$/.test(t)) return { type: "ainews", topic: aiTopicFromWords(t) };
    if (/\b(gta|grand theft auto) ?(6|six|vi)\b/.test(t) && /\b(news|headlines|updates?|pc|p c|computer|rumou?rs?|leaks?)\b/.test(t) && !/^(play|add|remind|remember|note|put|queue)\b/.test(t)) return { type: "gtanews" };
    if (/\b(gaming|game|games|video game) (news|headlines)\b/.test(t)) return { type: "news", which: "gaming" };
    if (/^(news|headlines|whats the news|read (me )?the (news|headlines))$/.test(t)) return { type: "news", which: "" };
    if (/^(pause|stop|stop (the )?music|pause (the )?music)$/.test(t)) return { type: "pause" };
    if (/^(resume|continue|unpause|play|keep playing|play music)$/.test(t)) return { type: "resume" };
    { const N = "(\\d+|a|an|one|two|three|five|ten|fifteen|twenty|thirty|forty five|forty|fifty|sixty|ninety)";
      let m = t.match(new RegExp("^(?:fast forward|skip ahead|go forward|jump ahead|forward)(?: (?:by )?" + N + " ?(seconds?|secs?|minutes?|mins?))?$"));
      if (m) return { type: "seek", delta: (m[1] ? spokenSeconds(m[1], m[2]) || 30 : 30) * 1000 };
      m = t.match(new RegExp("^(?:rewind|skip back|jump back|go back|back up)(?: (?:by )?" + N + " ?(seconds?|secs?|minutes?|mins?))$")) || (/^rewind$/.test(t) ? [t] : null);
      if (m) return { type: "seek", delta: -((m[1] ? spokenSeconds(m[1], m[2]) || 15 : 15) * 1000) };
      m = t.match(/^(?:skip|jump|go) to (\d{1,2})[: ](\d{2})$/);
      if (m) return { type: "seek", abs: (Number(m[1]) * 60 + Number(m[2])) * 1000 };
    }
    if (/^(next|skip|next song|skip (this )?(song|track)|next track)$/.test(t)) return { type: "next" };
    if (/^(previous|back|go back|last song|previous (song|track))$/.test(t)) return { type: "previous" };
    if (/^(replay|play (that|this|it) again|restart|restart (the |this )?(song|track)|start (the |this )?(song|track) over|from the top)$/.test(t)) return { type: "replay" };
    if (/^(shuffle|toggle shuffle|shuffle (on|off)|turn (on|off) shuffle|turn shuffle (on|off))$/.test(t)) return { type: "shufflemode", want: /\bon\b/.test(t) ? true : /\boff\b/.test(t) ? false : null };
    if (/^(repeat|toggle repeat|repeat (off|on|this song|this track|the song|song|playlist|the playlist|one)|loop (this|the) (song|track)|stop repeating|turn (off|on) repeat)$/.test(t)) return { type: "repeatmode", want: /off|stop/.test(t) ? "off" : /song|track|one/.test(t) ? "track" : /playlist|\bon\b/.test(t) ? "context" : null };
    if (/volume up|louder|turn it up/.test(t)) return { type: "volume", delta: 15 };
    if (/volume down|quieter|softer|turn it down/.test(t)) return { type: "volume", delta: -15 };
    if (/whats playing|what is playing|what song is this|whats this song/.test(t)) return { type: "nowplaying" };
    if (/\b(my|whats my) (apex )?(rank|stats)\b|\bapex (rank|stats)\b/.test(t)) return { type: "apexrank" };
    if (/\b(apex )?servers?\b.*\b(up|down|status|working)\b|\bapex (server|servers)\b/.test(t)) return { type: "apexservers" };
    if (/\bapex news\b|\bnews\b.*\bapex\b/.test(t)) return { type: "apexnews" };
    if (/\b(apex|apex legends)\b/.test(t) || /\branked map\b/.test(t)) {
      if (/ranked/.test(t)) return { type: "apex", mode: "ranked" };
      if (/mixtape|ltm|limited/.test(t)) return { type: "apex", mode: "ltm" };
      return { type: "apex", mode: "pubs" };
    }

    const dm = t.match(/^(?:switch|move|transfer|send|play|listen|put)(?: it| music| this| the music| spotify)? (?:on|to|over to) (?:my |the )?(.+)$/);
    if (dm && /computer|pc|laptop|desktop|mac|windows|phone|iphone|mobile|ipad|tablet|tv|television|speaker|echo|alexa|sonos|homepod|xbox|playstation|ps5|console|car/.test(dm[1])) {
      return { type: "device", target: dm[1] };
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
    orbState("thinking");
    try {
      const cmd = parseCommand(text);
      if (cmd.type === "unknown") { teachMe(text); return; }
      learnRecord(text, cmd);
      pendingAck = /^(toggle|pause|resume|next|previous|seek|pladd|plcopy|replay|shufflemode|repeatmode|volume|playlist|device|listadd|gametime|setgame)$/.test(cmd.type) ||
        (isAlfred() && /^(apex|weather|brief|news|status|mission|rank|rptrend|patch|list|countdown|squad|protocol|focus|weekly|challenge|shop|subs|ainews|gtanews)$/.test(cmd.type));
      if (!/^(apex|unknown$|list|brief|weather|news|gametime|setgame|status|mission|chat|goodnight|sleep|squad|habit|protocol|learned|forget|callme|focus|weekly|lab|shop|subs|ainews|gtanews|patch|rptrend|challenge|challengedone|choredone|rank|breathe|mood|countdown|quote|privacy|theme|widget|meal|suitup|alfred|cipher|journal|citymap|cave)/.test(cmd.type) && !connected) {
        say(DEMO ? "Music works once Spotify is connected." : "Connect Spotify first, then I can do that.");
        return;
      }
      switch (cmd.type) {
        case "toggle": {
          const st = await spotify("GET", "/me/player");
          if (st && st.is_playing) { await player("PUT", "/me/player/pause"); say(quip("Paused.", ["Paused.", "Paused. Enjoy the silence.", "Music on hold."])); }
          else { await withDevice((d) => spotify("PUT", "/me/player/play?device_id=" + d.id)); say(quip("Playing.", ["Playing.", "And we're back.", "Resuming the soundtrack."])); }
          break;
        }
        case "pause":
          await player("PUT", "/me/player/pause");
          say(quip("Paused.", ["Paused.", "Paused. Enjoy the silence.", "Music on hold."]));
          break;
        case "resume":
          await withDevice((d) => spotify("PUT", "/me/player/play?device_id=" + d.id));
          say("Resuming.");
          break;
        case "pladd":
          await runSongAdd(cmd);
          break;
        case "plcopy":
          await runPlaylistCopy(cmd);
          break;
        case "listundo": {
          const d = undoDelete();
          say(d ? "Put back " + d.label + "." : "There's nothing recent to undo.");
          break;
        }
        case "plundo": {
          const L = await undoSongAdd();
          say(L ? "Undone. Removed " + L.uris.length + " song" + (L.uris.length > 1 ? "s" : "") + " from " + L.name + "." : "There's nothing recent to undo.");
          break;
        }
        case "seek": {
          const pos = await seekTo(cmd.delta || 0, cmd.abs);
          if (pos == null) { say("Nothing's playing at the moment."); break; }
          say(cmd.abs != null ? "Jumping to " + fmtMs(pos) + "." : cmd.delta > 0 ? quip("Forward " + Math.round(cmd.delta / 1000) + " seconds.", ["Forward " + Math.round(cmd.delta / 1000) + " seconds.", "Skipping ahead."]) : quip("Back " + Math.round(-cmd.delta / 1000) + " seconds.", ["Back " + Math.round(-cmd.delta / 1000) + " seconds.", "Rewinding a touch."]));
          break;
        }
        case "next":
          await player("POST", "/me/player/next");
          say(quip("Skipping.", ["Skipping.", "Next. That one wasn't working for me either.", "Skipped. No hard feelings."]));
          break;
        case "replay":
          await player("PUT", "/me/player/seek?position_ms=0");
          say(quip("From the top.", ["From the top.", "Once more, from the beginning.", "Encore, as requested."]));
          setTimeout(refreshMusic, 600);
          break;
        case "shufflemode": {
          const st = lastState || await spotify("GET", "/me/player");
          const on = cmd.want == null ? !(st && st.shuffle_state) : cmd.want;
          await player("PUT", "/me/player/shuffle?state=" + on);
          say(on ? quip("Shuffle on.", ["Shuffle on.", "Shuffle on. Chaos, but curated."]) : quip("Shuffle off.", ["Shuffle off.", "Shuffle off. Order restored."]));
          setTimeout(refreshMusic, 600);
          break;
        }
        case "repeatmode": {
          const st = lastState || await spotify("GET", "/me/player");
          const cur = (st && st.repeat_state) || "off";
          const next = cmd.want || (cur === "off" ? "context" : cur === "context" ? "track" : "off");
          await player("PUT", "/me/player/repeat?state=" + next);
          say(next === "track" ? quip("Repeating this song.", ["Repeating this song.", "On a loop. You must really like this one."]) : next === "context" ? "Repeating the playlist." : "Repeat off.");
          setTimeout(refreshMusic, 600);
          break;
        }
        case "previous":
          await player("POST", "/me/player/previous");
          say(quip("Going back.", ["Going back.", "Once more, with feeling.", "Rewinding."]));
          break;
        case "volume": {
          const state = await spotify("GET", "/me/player");
          const now = (state && state.device && state.device.volume_percent) ?? 50;
          const next = Math.max(0, Math.min(100, now + cmd.delta));
          await player("PUT", "/me/player/volume?volume_percent=" + next);
          say("Volume " + next + ".");
          break;
        }
        case "nowplaying": {
          const cur = await spotify("GET", "/me/player/currently-playing");
          if (cur && cur.item) {
            const artists = (cur.item.artists || []).map((a) => a.name).join(", ");
            say("This is " + cur.item.name + (artists ? " by " + artists : "") + ".");
            const im = cur.item.album && cur.item.album.images && cur.item.album.images[0];
            if (currentTab === "jarvis") holo({ kicker: "AUDIO · NOW PLAYING", img: im ? im.url : "", big: cur.item.name, sub: artists, open: () => switchTab("music"), openLabel: "MUSIC" });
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
        case "gametime":
          await gameTime();
          break;
        case "setgame":
          localStorage.setItem("game_playlist", cmd.name);
          say("Got it. Game time will play " + cmd.name + ".");
          break;
        case "listadd":
          addToList(cmd.kind, cmd.text.charAt(0).toUpperCase() + cmd.text.slice(1));
          say(cmd.kind === "notes" ? "Noted." : cmd.kind === "remind" ? "Okay, I'll keep that in your reminders." : "Added " + cmd.text + " to your list.");
          break;
        case "listread":
          readList();
          break;
        case "brief":
          await Promise.all([loadWeather(), loadTodayNews()]);
          switchTab("today");
          say(buildBriefing());
          break;
        case "weather":
          await answerWeather(cmd.kind);
          break;
        case "news":
          await loadTodayNews();
          switchTab("today");
          readHeadlines(cmd.which);
          break;
        case "device":
          await switchDeviceByWords(cmd.target);
          break;
        case "apexrank":
          await answerRank();
          break;
        case "protocol":
          await runProtocol(cmd.name);
          break;
        case "goodnight":
          await goodnight();
          break;
        case "sleep":
          setSleep(cmd.mins);
          say(cmd.mins ? quip("Music stops in " + cmd.mins + " minutes.", ["Music stops in " + cmd.mins + " minutes. Keep the app open so I can do it.", "Sleep timer set for " + cmd.mins + " minutes. Drift away whenever you're ready."]) : "Sleep timer cancelled.");
          break;
        case "squad":
          await answerSquad();
          break;
        case "habit": {
          const r = checkHabit(cmd.name);
          if (currentTab === "lab") renderLab();
          say(r.h.name + " logged. " + (r.streak > 1 ? quip(r.streak + "-day streak.", [r.streak + "-day streak. I'm genuinely impressed.", r.streak + " days running. Don't stop now.", "That's " + r.streak + " in a row. Splendid."]) : quip("Day one.", ["Day one. Every streak starts somewhere.", "Logged. Day one of greatness."])));
          break;
        }
        case "challenge":
          answerChallenge();
          break;
        case "meal": {
          const M = loadJ("meals", {}), k = dayKey();
          if (cmd.log) {
            M[k] = (M[k] || 0) + 1; for (const d of Object.keys(M)) if (d < dayKey(new Date(Date.now() - 14 * 864e5))) delete M[d]; saveJ("meals", M);
            bonusXP("meal", 3, 5, "meal");
            say(isAlfred() ? pick(["Good. That's one less thing for me to worry about.", "Excellent. A well-fed hero is a useful hero.", "Noted, with some relief."]) : "Logged a meal. Good.");
          } else say(M[k] ? "Yes, " + M[k] + (M[k] > 1 ? " times" : " time") + " today." : isAlfred() ? "Not that I've seen. Something small, at least?" : "No meals logged today.");
          renderAlfred();
          break;
        }
        case "suitup": {
          const P = getProtocols(), g = P.find((x) => /gym/i.test(x.name)) || P[0];
          say(isAlfred() ? "Suit's pressed. Starting " + (g ? g.name : "your") + " protocol." : "Starting " + (g ? g.name : "your") + " protocol.");
          if (g) setTimeout(() => runProtocol(g.name), 1800);
          break;
        }
        case "alfred":
          say(alfredLine());
          break;
        case "cave":
          openCave();
          say(isAlfred() ? "Down to the cave. Mind the steps." : "Opening the cave.");
          break;
        case "citymap":
          switchTab("today"); setTimeout(() => { const c = $("citymap-card"); if (c) c.scrollIntoView({ block: "center" }); openCityMap(); }, 200);
          say(isAlfred() ? "The city, as requested." : "Here's your area.");
          break;
        case "journal": {
          switchTab("lab"); setTimeout(() => { const c = $("journal-card"); if (c) c.scrollIntoView({ block: "center" }); }, 150);
          const P = journalPage(dayKey());
          say(P.lines.length ? P.lines.slice(0, 3).join(" ") + " " + P.close : P.close);
          break;
        }
        case "cipher": {
          switchTab("lab"); setTimeout(() => { const c = $("cipher-card"); if (c) c.scrollIntoView({ block: "center" }); }, 150);
          const C = cipherState();
          say(C.solved ? "You've already cracked today's cipher." : isAlfred() ? "Today's message is waiting. Start with the short words." : "Here's today's cipher.");
          break;
        }
        case "theme":
          if (cmd.id) say(setTheme(cmd.id));
          else { switchTab("lab"); setTimeout(() => { const c = $("theme-card"); if (c) c.scrollIntoView({ block: "center" }); }, 150); say("Pick a look. Batcomputer, Batman Red Rain, Night Ops or Desert."); }
          break;
        case "widget":
          say("Sending today's numbers to your widget.");
          setTimeout(sendToWidget, 1200);
          break;
        case "rank":
          answerRank();
          break;
        case "breathe":
          say(quip("Breathe with me.", ["Breathe with me. One minute.", "Right. Follow the circle.", "Let's slow things down."]));
          setTimeout(startBreath, 900);
          break;
        case "mood":
          if (cmd.v) { setMood(cmd.v); say("Noted: " + MOODS[cmd.v - 1][1].toLowerCase() + ". " + (cmd.v <= 2 ? quip("Tomorrow's a fresh start.", ["Tomorrow's a fresh start. I'll be here.", "Noted. Be kind to yourself tonight."]) : cmd.v >= 4 ? quip("Glad to hear it.", ["Glad to hear it.", "Splendid. Let's keep that going."]) : "Steady as she goes.")); }
          else { switchTab("lab"); setTimeout(() => { const c = $("mind-card"); if (c) c.scrollIntoView({ block: "center" }); }, 150); say("How was today? Tap a face."); }
          break;
        case "countdown":
          answerCountdown(cmd.what);
          break;
        case "quote":
          answerQuote(!!cmd.another);
          break;
        case "privacy":
          switchTab("lab"); setTimeout(() => { const c = $("privacy-card"); if (c) c.scrollIntoView({ block: "start" }); }, 150);
          say("Everything I keep is listed here. All of it stays on this phone.");
          break;
        case "challengedone": {
          const c = CHALLENGES[dailyState().ch];
          say(completeChallenge() ? quip("Challenge done.", ["Challenge complete: " + c.t + ". That's " + challengeStreak() + " in a row. Splendid.", "Logged. " + c.t + ". Consider me impressed."]) : "Already done today. Overachiever.");
          if (currentTab === "lab") renderDaily();
          break;
        }
        case "choredone": {
          const i = choreByWords(cmd.text), D = dailyState();
          if (i < 0) { say("I couldn't match that to today's chores."); break; }
          D.chores[i].done = true; saveDaily(D); logDay((x) => { x.chores = (x.chores || 0) + 1; }); checkAutoChallenge();
          const left = D.chores.filter((x) => !x.done).length;
          say(D.chores[i].t + ": done. " + (left ? left + " to go." : quip("All chores done.", ["All chores done. The house thanks you.", "That's the lot. Domestic excellence."])));
          if (currentTab === "lab") renderDaily();
          break;
        }
        case "rptrend":
          await answerRpTrend();
          break;
        case "patch":
          await answerPatch();
          break;
        case "focus":
          if (cmd.mins) { startFocus(cmd.mins); say(quip("Focus mode for " + cmd.mins + " minutes.", ["Focus mode engaged for " + cmd.mins + " minutes. I'll hold your calls.", cmd.mins + " minutes on the clock. Distractions are now my problem."])); }
          else { stopFocus(false); say("Focus mode off."); }
          break;
        case "weekly":
          weeklyReport();
          break;
        case "shop":
          await answerShop(cmd.kind);
          break;
        case "gtanews":
          await answerGtaNews();
          break;
        case "ainews":
          await answerAiNews(cmd.topic);
          break;
        case "subs":
          if (cmd.note) answerSubNote(cmd.note); else answerSubs(cmd.kind);
          break;
        case "lab":
          switchTab("lab"); say(quip("Opening the Lab.", ["Welcome to the Lab. Mind the wiring.", "The Lab is open. Try not to blow anything up."]));
          break;
        case "learned":
          learnedReport();
          break;
        case "forget":
          ["learn_log", "learn_alias", "pl_counts"].forEach((k) => localStorage.removeItem(k));
          renderSuggestions();
          say(quip("Done. I've forgotten what I learned.", ["Memory wiped. Who are you again? Kidding. Mostly.", "Done. A clean slate. Do be gentle with me this time."]));
          break;
        case "callme": {
          const n = cmd.name.replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 24);
          localStorage.setItem("user_name", n);
          say(quip("Okay, " + n + ".", ["Very good. " + n + " it is.", "Noted, " + n + ". I'll use it wisely."]));
          break;
        }
        case "chat":
          if (cmd.line) say(cmd.line); else { orbState(null); replyEl.textContent = "…"; }
          break;
        case "status":
          statusReport();
          break;
        case "mission":
          await missionBriefing();
          break;
        case "apexservers":
          await answerServers();
          break;
        case "apexnews":
          switchTab("apex"); switchApexPane("news");
          say("Here's the latest Apex news.");
          break;
        default:
          say(quip("Sorry, I didn't catch that. Try “play my gym playlist”.", ["Sorry, I didn't catch that. Try “play my gym playlist”, or say “what can I say”.", "I'm afraid that one went over my head. Try “play my gym playlist”.", "Sorry, I didn't follow. Even I have limits. Try “mission briefing” or “status report”."]));
      }
    } catch (e) {
      say(friendlyError(e));
    } finally {
      pendingAck = false;
      if (orb.classList.contains("thinking")) orbState(null);
      renderSuggestions();
      applyMood();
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
      bumpPlaylist(best.item.id);
      const pn = best.item.name.toLowerCase();
      const extra = !witOn() ? "" : /gym|workout|lift|run/.test(pn) ? " Try not to drop anything heavy." : /chill|sleep|lofi|relax/.test(pn) ? " Adjusting the mood accordingly." : /game|apex|grind/.test(pn) ? " Good luck out there." : lateNight() ? " A bold choice for this hour." : "";
      say("Playing " + best.item.name + (shuffle ? " on shuffle." : ".") + extra);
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
    if (e.status === 403 && /restriction/i.test(e.message || "")) return "Spotify won't allow that on this song right now. Try again in a moment, or from the Spotify app.";
    if (e.status === 403) return "Spotify said no. Make sure your account is added under User Management in the Spotify dashboard.";
    if (e.status === 401 || e.signedOut) return "Please connect Spotify again.";
    if (e.status === 429) return "Spotify is asking us to slow down. Give it a minute, then try again.";
    if (e instanceof TypeError && /fetch|load|network/i.test(e.message)) return "I couldn't reach the internet. Check your signal and try again.";
    return "Something went wrong: " + e.message;
  }

  // ---------- Add songs to your playlists (v1.028) ----------
  // Uses this app's own Spotify login. Needs the "edit playlists" permission (one extra sign-in).
  const hasEditScope = () => /playlist-modify-(private|public)/.test(localStorage.getItem("sp_scope") || "");
  async function myId() {
    let id = localStorage.getItem("sp_me");
    if (!id) { const me = await spotify("GET", "/me"); id = me && me.id; if (id) localStorage.setItem("sp_me", id); }
    return id;
  }
  const plId = (uri) => String(uri || "").split(":").pop();
  async function editablePlaylists(force) {
    const [lists, me] = await Promise.all([getPlaylists(force), myId()]);
    return lists.filter((p) => p.owner === me || p.collab);
  }
  // "goosebumps - Travis Scott", "goosebumps by travis scott", "1. goosebumps – Travis Scott"
  function songParts(line) {
    let x = String(line || "").replace(/^\s*(\d+[.)]|[-*•·])\s*/, "").trim().replace(/^["“']|["”']$/g, "");
    let m = x.match(/^(.+?)\s+[-–—]\s+(.+)$/) || x.match(/^(.+?)\s+by\s+(.+)$/i);
    return m ? { song: m[1].trim(), artist: m[2].trim() } : { song: x, artist: "" };
  }
  async function searchTracks(q) {
    for (let tries = 0; tries < 2; tries++) {
      try { const r = await spotify("GET", "/search?type=track&limit=5&q=" + encodeURIComponent(q)); return (r && r.tracks && r.tracks.items) || []; }
      catch (e) { if (e.status === 429 && !tries) { await wait(2000); continue; } throw e; }
    }
    return [];
  }
  const trackOut = (t, score) => ({ uri: t.uri, name: t.name, artists: (t.artists || []).map((a) => a.name).join(", "), img: t.album && t.album.images && t.album.images.length ? t.album.images[t.album.images.length - 1].url : "", score });
  // Find the best Spotify match for one line. Returns { ...track, score } or null.
  async function findTrack(line) {
    const { song, artist } = songParts(line);
    if (!song) return null;
    let items = await searchTracks(artist ? "track:" + song + " artist:" + artist : song);
    if (!items.length && artist) items = await searchTracks(song + " " + artist);
    let best = null;
    items.forEach((t, i) => {
      const nm = similarity(song, t.name.replace(/\s*[(\[-].*$/, "")) ;
      const ar = artist ? Math.max(...(t.artists || []).map((a) => similarity(artist, a.name)), 0) : 0.6;
      const score = nm * 0.65 + ar * 0.3 + (i === 0 ? 0.05 : 0);
      if (!best || score > best.score) best = trackOut(t, score);
    });
    return best && best.score >= 0.45 ? best : null;
  }
  async function playlistUris(id) {
    const have = new Set();
    let path = "/playlists/" + id + "/items?limit=50";
    for (let n = 0; path && n < 20; n++) {
      const page = await spotify("GET", path);
      for (const x of (page && page.items) || []) { const it = x && (x.item || x.track); if (it && it.uri) have.add(it.uri); }
      path = page && page.next ? page.next.replace(API, "") : null;
    }
    return have;
  }
  let lastSongAdd = null;
  async function addToPlaylist(pl, tracks) {
    const id = plId(pl.uri);
    let have = new Set();
    try { have = await playlistUris(id); } catch (_) {}
    const fresh = [], seen = new Set();
    for (const t of tracks) if (!have.has(t.uri) && !seen.has(t.uri)) { seen.add(t.uri); fresh.push(t); }
    for (let i = 0; i < fresh.length; i += 100) await spotify("POST", "/playlists/" + id + "/items", { uris: fresh.slice(i, i + 100).map((t) => t.uri) });
    if (fresh.length) lastSongAdd = { id, name: pl.name, uris: fresh.map((t) => t.uri), at: Date.now() };
    return { added: fresh, dupes: tracks.length - fresh.length };
  }
  async function undoSongAdd() {
    const L = lastSongAdd;
    if (!L || Date.now() - L.at > 30 * 60000) return null;
    for (let i = 0; i < L.uris.length; i += 100) await spotify("DELETE", "/playlists/" + L.id + "/items", { items: L.uris.slice(i, i + 100).map((uri) => ({ uri })) });
    lastSongAdd = null;
    return L;
  }
  function askForEditScope() {
    const msg = "I need one quick Spotify sign-in so I'm allowed to add songs. Nothing else changes.";
    if (currentTab === "jarvis") holo({ kicker: "PERMISSION NEEDED", big: "ALLOW ADDING SONGS", sub: msg, choices: [{ label: "Sign in to Spotify", pick: login }, { label: "Not now", ghost: true, pick: () => {} }] });
    say(msg);
    renderAddSongs();
  }
  // Split "a, b and c" into songs. Without commas, keep it as one (titles like "Black and Yellow").
  function splitSongs(txt) {
    const parts = String(txt).split(/\s*[,;\n]\s*/).map((x) => x.replace(/^and\s+/i, "").trim()).filter(Boolean);
    if (parts.length > 1) { const last = parts[parts.length - 1]; const m = last.match(/^(.+?)\s+and\s+(.+)$/i); if (m && !/\s(by|-)\s/i.test(m[1])) parts.splice(-1, 1, m[1], m[2]); }
    return parts;
  }
  const LIST_WORDS = /^(to ?do|to do|todo|list|to ?do list|todo list|shopping list|reminders?|notes?|my list)$/;
  function parseSongAdd(raw) {
    const r = String(raw || "").trim().replace(/[.!?]+$/, "").replace(/^(hey |ok |okay )?(jarvis|alfred)[,!]?\s+/i, "").replace(/^please\s+/i, "");
    const m = r.match(/^(?:add|put|save|throw)\s+(.+?)\s+(?:to|in|into|on|onto)\s+(?:my\s+|the\s+)?(.+?)(?:\s+playlist)?$/i);
    if (!m) return null;
    const target = m[2].trim(), tn = normalize(target);
    if (LIST_WORDS.test(tn)) return null;
    const cache = loadJ("playlists_cache4", null), pls = (cache && cache.items) || [];
    const hit = bestMatch(target, pls);
    if (!(hit && hit.score >= 0.6) && !/playlist/i.test(r)) return null;
    const what = m[1].trim();
    const src = playlistSource(what);
    if (src) return { type: "plcopy", source: src, target };
    if (/^(this|this song|this track|the current song|current song|whats playing|what's playing|it|that song)$/i.test(what)) return { type: "pladd", current: true, target };
    return { type: "pladd", songs: splitSongs(what), target };
  }
  // "add the nonstop pop playlist from gta 5 to my mix": a whole playlist, never a song search (v1.030)
  // Song lists Jarvis knows by heart (titles and artists only), for radio stations and the like.
  const KNOWN_LISTS = [
    { name: "Non-Stop-Pop FM (GTA V)", keys: ["non stop pop", "nonstop pop", "non stop pop fm", "nonstop pop fm", "gta pop radio", "gta 5 pop radio", "gta v pop radio"],
      songs: ["Pure Shores - All Saints", "1 Thing - Amerie", "Gimme More - Britney Spears", "The Rhythm of the Night - Corona", "Glamorous - Fergie", "Adult Education - Hall & Oates", "Don't Wanna Fall In Love - Jane Child", "Work Freemasons - Kelly Rowland", "Scandalous - Mis-Teeq", "Lady (Hear Me Tonight) - Modjo", "Anthem - N-Joi", "West End Girls - Pet Shop Boys", "Only Girl (In The World) - Rihanna", "With Every Heartbeat - Robyn", "Music Sounds Better With You - Stardust", "Everything She Wants - Wham!", "I Want It That Way - Backstreet Boys", "Meet Me Halfway - The Black Eyed Peas", "On Our Own - Bobby Brown", "Smalltown Boy - Bronski Beat", "Me & U - Cassie", "Days Go By - Dirty Vegas", "Wait - Robert Howard", "Feel Good Inc. - Gorillaz", "New Sensation - INXS", "Alright - Jamiroquai", "Applause - Lady Gaga", "Living In A Box - Living In A Box", "Tennis Court - Lorde", "Bad Girls - M.I.A.", "Midnight City - M83", "Cooler Than Me - Mike Posner", "The Time Is Now - Moloko", "Tape Loop - Morcheeba", "Moves Like Jagger - Maroon 5", "Promises, Promises - Naked Eyes", "Send Me an Angel - Real Life", "Kids - Robbie Williams", "Something Got Me Started - Simply Red", "Let's Go All the Way - Sly Fox", "6 Underground - Sneaker Pimps", "Tell It to My Heart - Taylor Dayne"] },
  ];
  // Returns the source name if the words describe a playlist/station rather than songs.
  function playlistSource(what) {
    const w = String(what || "").trim();
    let m = w.match(/^(?:all\s+)?(?:the\s+)?(?:songs|tracks|music)\s+(?:from|in|on|off)\s+(?:the\s+|my\s+)?(.+)$/i);
    if (m) return m[1].replace(/\s+playlist$/i, "").trim();
    m = w.match(/^(?:the\s+|my\s+|a\s+)?(?:whole\s+|entire\s+)?(.+?)\s+(?:playlist|radio station|radio|station|soundtrack|album)(?:\s+(?:from|in|on|off)\s+(.+))?$/i);
    if (m) return (m[1] + (m[2] ? " " + m[2] : "")).trim();
    if (knownList(w)) return w;
    return null;
  }
  function knownList(name) {
    const n = normalize(name).replace(/\b(the|from|in|on|playlist|radio|station|fm|of)\b/g, " ").replace(/\s+/g, " ").trim();
    for (const L of KNOWN_LISTS) for (const k of L.keys) {
      const kn = normalize(k);
      if (n.includes(kn.replace(/ fm$/, "")) || similarity(n, kn) > 0.8) return L;
    }
    return null;
  }
  async function runPlaylistCopy(cmd) {
    if (!hasEditScope()) { askForEditScope(); return; }
    const lists = await editablePlaylists();
    const hit = bestMatch(cmd.target, lists);
    if (!hit || hit.score < 0.5) { say("I couldn't find a playlist of yours called " + cmd.target + ". I can only add to playlists you own."); return; }
    const dest = hit.item;
    // 1. A list Jarvis knows: open the paste panel filled in, so you check every match.
    const known = knownList(cmd.source);
    if (known) { openBulkWith(dest, known.songs, "From " + known.name + ": " + known.songs.length + " songs. Check the matches, then tap Add."); say("I know that one: " + known.songs.length + " songs from " + known.name + ". I've lined them up on the Music tab. Check them, then tap Add."); return; }
    // 2. One of your own playlists: Spotify lets me read those.
    const all = await getPlaylists();
    const src = bestMatch(cmd.source, all.filter((p) => p.uri !== dest.uri));
    if (src && src.score >= 0.7) {
      let uris = null;
      try { uris = [...(await playlistUris(src.item.id))]; } catch (_) { uris = null; }
      if (uris && uris.length) {
        const have = await playlistUris(dest.id), fresh = uris.filter((u) => !have.has(u));
        if (!fresh.length) { say("Everything in " + src.item.name + " is already in " + dest.name + "."); return; }
        holo({ kicker: "COPY PLAYLIST", big: "+" + fresh.length + " SONG" + (fresh.length > 1 ? "S" : ""), sub: "From " + src.item.name + " into " + dest.name + (uris.length - fresh.length ? " (" + (uris.length - fresh.length) + " already there)" : "") + ".", stay: 60000,
          choices: [{ label: "Add them", pick: () => copyUris(dest, fresh, src.item.name) }, { label: "Cancel", ghost: true, pick: () => toast("Nothing added.") }] });
        say("Found " + src.item.name + ". Tap Add them to copy " + fresh.length + " song" + (fresh.length > 1 ? "s" : "") + " into " + dest.name + ".");
        return;
      }
    }
    // 3. Anything else: be honest, never guess a song.
    holo({ kicker: "PLAYLIST NOT AVAILABLE", big: "CAN'T READ IT", sub: "Spotify only lets me see the songs inside playlists you own or collaborate on. Ask Claude in chat for the \"" + cmd.source.slice(0, 60) + "\" song list and paste it on the Music tab.", stay: 20000,
      choices: [{ label: "Open the paste box", pick: () => openBulkWith(dest, [], "Paste the song list here, one per line.") }] });
    say("I can't read the songs in " + cmd.source + ". Spotify only shows me playlists you own. Ask Claude in chat for the song list and paste it on the Music tab.");
  }
  async function copyUris(dest, uris, fromName) {
    const tracks = uris.map((u) => ({ uri: u, name: "", artists: "" }));
    const res = await addToPlaylist(dest, tracks);
    say("Added " + res.added.length + " songs from " + fromName + " to " + dest.name + ". Say \"undo that\" to take them off.");
  }
  async function openBulkWith(dest, songs, note) {
    switchTab("music");
    await renderAddSongs();
    const sel = $("as-pl"); if (sel) sel.value = dest.uri;
    if ($("as-text")) $("as-text").value = songs.join("\n");
    if (note && $("as-note")) $("as-note").textContent = note;
    const box = $("addsongs"); if (box && box.scrollIntoView) box.scrollIntoView({ behavior: "smooth", block: "start" });
    if (songs.length && hasEditScope()) asFind();
  }
  async function runSongAdd(cmd) {
    if (!hasEditScope()) { askForEditScope(); return; }
    const lists = await editablePlaylists();
    let hit = bestMatch(cmd.target, lists);
    if (!hit || hit.score < 0.5) { hit = bestMatch(cmd.target, await editablePlaylists(true)); }
    if (!hit || hit.score < 0.5) { say("I couldn't find a playlist of yours called " + cmd.target + ". I can only add to playlists you own."); return; }
    const pl = hit.item;
    let found = [], missing = [];
    if (cmd.current) {
      const st = await spotify("GET", "/me/player");
      if (!st || !st.item) { say("Nothing's playing, so there's nothing to add."); return; }
      found = [trackOut(st.item, 1)];
    } else {
      for (const line of cmd.songs) {
        let t = await findTrack(line);
        // Voice without commas: "goosebumps and broccoli" may be two songs.
        if (cmd.songs.length === 1 && / and /i.test(line) && (!t || t.score < 0.62 || !/\band\b|&/i.test(t.name))) {
          const two = line.split(/\s+and\s+/i); const a = await findTrack(two[0]), b = await findTrack(two.slice(1).join(" and "));
          if (a && b) { found.push(a, b); continue; }
        }
        if (t) found.push(t); else missing.push(line);
        await wait(120);
      }
    }
    if (!found.length) { say("I couldn't find " + (missing.length === 1 ? missing[0] : "those songs") + " on Spotify. Try adding the artist, like \"song by artist\"."); return; }
    const res = await addToPlaylist(pl, found);
    const n = res.added.length;
    const line = n === 1 ? "Added " + res.added[0].name + " by " + res.added[0].artists + " to " + pl.name + "."
      : n ? "Added " + n + " songs to " + pl.name + "." : "Already in " + pl.name + ". Nothing to add.";
    const extra = (res.dupes && n ? " " + res.dupes + " already there." : "") + (missing.length ? " Couldn't find: " + missing.join(", ") + "." : "");
    if (currentTab === "jarvis") holo({ kicker: "PLAYLIST · " + pl.name.toUpperCase(), big: n ? "+" + n + " SONG" + (n > 1 ? "S" : "") : "NO CHANGE",
      rows: res.added.slice(0, 6).map((t) => [t.name, t.artists, "ok"]).concat(missing.slice(0, 3).map((x) => ["NOT FOUND", x, "warn"])),
      choices: n ? [{ label: "Undo", ghost: true, pick: () => run("undo that") }] : undefined });
    say(line + extra + (n ? " Say \"undo that\" if I got it wrong." : ""));
  }

  // Bulk adder on the Music tab: paste a list, check the matches, then add.
  let asFound = [];
  async function renderAddSongs() {
    const box = $("addsongs"); if (!box) return;
    const allow = $("as-allow"), form = $("as-form");
    if (!connected && !DEMO) { box.classList.add("off"); $("as-note").textContent = "Connect Spotify first."; allow.hidden = true; form.hidden = true; return; }
    box.classList.remove("off");
    if (!DEMO && !hasEditScope()) { allow.hidden = false; form.hidden = true; $("as-note").textContent = "One quick Spotify sign-in lets me add songs to your playlists. Nothing else changes."; return; }
    allow.hidden = true; form.hidden = false; $("as-note").textContent = "Type or paste songs, one per line. \"Song - Artist\" helps me pick the right one.";
    const sel = $("as-pl"); if (sel.options.length > 1) return;
    try {
      const lists = DEMO ? [{ name: "Coding Vibe Mix", uri: "spotify:playlist:demo1" }, { name: "Gym", uri: "spotify:playlist:demo2" }] : await editablePlaylists();
      sel.innerHTML = "";
      for (const p of lists) { const o = document.createElement("option"); o.value = p.uri; o.textContent = p.name; sel.appendChild(o); }
    } catch (e) { $("as-note").textContent = friendlyError(e); }
  }
  function paintFound() {
    const ul = $("as-results"); ul.innerHTML = "";
    asFound.forEach((r, i) => {
      const li = document.createElement("li"); li.className = "as-row" + (r.t ? "" : " miss") + (r.dupe ? " dupe" : "");
      li.innerHTML = '<input type="checkbox" class="as-ck"><span class="as-art"></span><span class="as-txt"><b></b><small></small></span>';
      const ck = li.querySelector(".as-ck");
      ck.checked = !!r.t && !r.dupe && r.on !== false; ck.disabled = !r.t || r.dupe;
      ck.onchange = () => { r.on = ck.checked; paintCount(); };
      if (r.t && r.t.img) li.querySelector(".as-art").style.backgroundImage = "url('" + safeImg(r.t.img) + "')";
      li.querySelector("b").textContent = r.t ? r.t.name : r.line;
      li.querySelector("small").textContent = r.t ? r.t.artists + (r.dupe ? " · already in playlist" : r.t.score < 0.62 ? " · best guess, check me" : "") : "not found on Spotify";
      ul.appendChild(li);
    });
    paintCount();
  }
  function paintCount() {
    const n = asFound.filter((r) => r.t && !r.dupe && r.on !== false).length;
    $("as-actions").hidden = !asFound.length;
    $("as-add").textContent = "Add " + n + " song" + (n === 1 ? "" : "s");
    $("as-add").disabled = !n;
  }
  async function asFind() {
    const lines = $("as-text").value.split(/\n+/).map((x) => x.trim()).filter(Boolean).slice(0, 100);
    if (!lines.length) { toast("Type at least one song."); return; }
    $("as-find").disabled = true; asFound = []; paintFound();
    const plUri = $("as-pl").value;
    let have = new Set();
    try { if (!DEMO) have = await playlistUris(plId(plUri)); } catch (_) {}
    for (let i = 0; i < lines.length; i++) {
      $("as-find").textContent = "Finding " + (i + 1) + " of " + lines.length + "…";
      let t = null;
      try { t = DEMO ? demoTrack(lines[i]) : await findTrack(lines[i]); } catch (e) { toast(friendlyError(e)); break; }
      asFound.push({ line: lines[i], t, dupe: !!(t && have.has(t.uri)) });
      paintFound();
      if (!DEMO) await wait(120);
    }
    $("as-find").disabled = false; $("as-find").textContent = "Find songs";
  }
  function demoTrack(line) {
    const { song, artist } = songParts(line);
    if (/zzz/i.test(song)) return null;
    return { uri: "spotify:track:" + normalize(song).replace(/ /g, ""), name: song.replace(/\b\w/g, (c) => c.toUpperCase()), artists: artist || "Various", img: "demo-cover.png", score: /vice city/i.test(line) ? 0.5 : 0.9 };
  }
  async function asAdd() {
    const pick = asFound.filter((r) => r.t && !r.dupe && r.on !== false).map((r) => r.t);
    if (!pick.length) return;
    const sel = $("as-pl"), pl = { uri: sel.value, name: sel.options[sel.selectedIndex].textContent };
    $("as-add").disabled = true; $("as-add").textContent = "Adding…";
    try {
      const res = DEMO ? { added: pick, dupes: 0 } : await addToPlaylist(pl, pick);
      asFound = []; paintFound(); $("as-text").value = "";
      $("as-done").hidden = false;
      $("as-done-t").textContent = "Added " + res.added.length + " song" + (res.added.length === 1 ? "" : "s") + " to " + pl.name + (res.dupes ? " (" + res.dupes + " already there)" : "") + ".";
      blip("done");
    } catch (e) { toast(friendlyError(e)); paintCount(); }
  }
  // A link like ?addsongs=<playlist id>&t=<track id>,<track id> (made for you in chat).
  // It never adds on its own: it shows the songs and waits for your tap.
  async function handleSongLink() {
    let src = location.search;
    if (!/addsongs=/.test(src)) { try { src = sessionStorage.getItem("pending_songs") || ""; } catch (_) { src = ""; } }
    try { sessionStorage.removeItem("pending_songs"); } catch (_) {}
    const q = new URLSearchParams(src);
    const pl = q.get("addsongs"), ids = (q.get("t") || "").split(",").map((x) => x.trim()).filter((x) => /^[A-Za-z0-9]{22}$/.test(x)).slice(0, 100);
    if (!pl || !ids.length) return;
    if (/addsongs=/.test(location.search)) history.replaceState({}, "", location.pathname);
    switchTab("music");
    setTimeout(async () => {
      const box = $("addsongs"); if (box) box.scrollIntoView({ block: "start" });
      if (!connected) { toast("Connect Spotify first, then open the link again."); return; }
      if (!hasEditScope()) { try { sessionStorage.setItem("pending_songs", src); } catch (_) {} askForEditScope(); return; }
      await renderAddSongs();
      const sel = $("as-pl"), want = "spotify:playlist:" + pl;
      const opt = [...sel.options].find((o) => o.value === want || normalize(o.textContent) === normalize(pl));
      if (!opt) { toast("That playlist isn't one of yours, so I can't add to it."); return; }
      sel.value = opt.value;
      let have = new Set(); try { have = await playlistUris(plId(opt.value)); } catch (_) {}
      asFound = [];
      // One song at a time: Spotify has dropped and restored its many-at-once lookup, and this one never went away.
      for (let i = 0; i < ids.length; i++) {
        $("as-note").textContent = "Loading song " + (i + 1) + " of " + ids.length + "…";
        try { const t = await spotify("GET", "/tracks/" + ids[i]); if (t && t.uri) asFound.push({ line: t.name, t: trackOut(t, 1), dupe: have.has(t.uri) }); }
        catch (e) { if (e.status !== 404 && e.status !== 400) throw e; asFound.push({ line: "Song " + (i + 1), t: null }); }
        if (i) await wait(80);
      }
      paintFound();
      $("as-note").textContent = "From your chat link: check the songs, then tap Add. Nothing is added until you do.";
    }, 600);
  }
  function initAddSongs() {
    const tap = (id, fn) => { const e = $(id); if (e) e.onclick = fn; };
    tap("as-allow", login);
    tap("as-find", asFind);
    tap("as-add", asAdd);
    tap("as-cancel", () => { asFound = []; paintFound(); });
    tap("as-again", () => { $("as-done").hidden = true; });
    const sel = $("as-pl"); if (sel) sel.onchange = () => { asFound = []; paintFound(); };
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
      orbState("listening");
      blip("listen");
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
      if (orb.classList.contains("listening")) orbState(null);
      // iOS sometimes ends without marking the result final.
      const text = finalText || recognizer._lastInterim || "";
      if (text) run(text);
    };
    try { recognizer.start(); } catch (e) { say("Couldn't start the mic: " + e.message); }
  }

  // ---------- Apex Legends Status API (one free key for everything) ----------
  async function alsGet(path) {
    let res;
    try {
      res = await fetch("https://api.apexlegendsstatus.com" + path + (path.includes("?") ? "&" : "?") + "auth=" + encodeURIComponent(APEX_KEY));
    } catch (_) {
      throw new Error("couldn't reach the Apex server (check your internet)");
    }
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch (_) {}
    const err = (body && !Array.isArray(body) && (body.Error || body.error)) || (!body && /^\s*error/i.test(text) ? text.replace(/^\s*error:?\s*/i, "").slice(0, 140) : "");
    if (res.status === 429) throw new Error("too many requests, try again in a moment");
    if (err || !res.ok || !body) { const e = new Error(err || "error " + res.status); e.status = res.status; throw e; }
    return body;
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
      next: { map: nextMap, code: nextCode, start: now + mins * 60, end: now + mins * 120 },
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
    document.querySelector("#meta-box .ji")?.syncMap?.();
    box.innerHTML = "";
    for (const mode of APEX_MODES) {
      const m = apexData[mode.key];
      if (!m || !m.current || !m.current.map) continue;
      const card = document.createElement("div");
      card.className = "map-card";
      if (m.current.asset) card.style.backgroundImage = "url('" + safeImg(m.current.asset) + "')";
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
    renderTimeline();
    tickApex();
  }

  let apexRefreshing = false;
  function tickApex() {
    if (!apexData) return;
    const pubs = apexData.battle_royale && apexData.battle_royale.current;
    if (pubs && pubs.map) {
      $("glance-apex").hidden = false;
      $("ga-map").textContent = pubs.map;
      $("ga-time").textContent = formatLeft(secsLeft(pubs)).replace(" left", "");
    }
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
      if (apexPane==="intel") intelSync();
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
    showOrGo({ kicker: "COMBAT INTEL · " + name.toUpperCase(), img: m.current.asset || "", big: m.current.map.toUpperCase(),
      rows: [["TIME LEFT", formatLeft(secsLeft(m.current)).replace(" left", "")]].concat(m.next && m.next.map ? [["NEXT", m.next.map]] : []),
      openLabel: "APEX" }, () => { switchTab("apex"); switchApexPane("maps"); });
  }

  // ---------- Apex sub-tabs ----------
  let apexPane = "intel";
  // Apex Intel · local planning, coaching and session history
  const intelRoles = {
    rotate:["Alter","Ash","Axle","Octane","Pathfinder","Valkyrie","Wraith"],
    scout:["Bloodhound","Crypto","Seer","Sparrow","Vantage"],
    hold:["Catalyst","Caustic","Rampart","Wattson"],
    reset:["Conduit","Gibraltar","Lifeline","Loba","Mirage","Newcastle"],
    pressure:["Ballistic","Bangalore","Fuse","Horizon","Mad Maggie","Revenant"]
  };
  const intelPlans = {
    "Storm Point":["Pathfinder","Bangalore","Loba","Nemesis","Volt","Scout the next ridge before leaving cover. Use smoke to cross open ground, then take height as a trio."],
    "E-District":["Alter","Mad Maggie","Wattson","Flatline","Prowler","Claim a roof with two exits. Pressure a floor from cover and leave a safe route back upstairs."],
    "World’s Edge":["Pathfinder","Gibraltar","Mad Maggie","R-301","Peacekeeper","Rotate through the choke early. Save the dome for a reset instead of committing it to the first knock."],
    "Olympus":["Valkyrie","Bangalore","Newcastle","G7 Scout","Volt","Use cover between buildings. Choose a landing spot before committing to a long rotation."],
    "Broken Moon":["Catalyst","Sparrow","Pathfinder","Nemesis","C.A.R.","Scout a rail exit before riding. Move off the landing immediately and cover the next approach."],
    "Kings Canyon":["Wraith","Bloodhound","Gibraltar","Flatline","R-99","Set a retreat route before taking a fight. Reset on the first sign of a third team."],
    "General":["Pathfinder","Bloodhound","Lifeline","R-301","Volt","Pick a covered route to the next ring. Take a fight only when both teammates can trade."]
  };
  // S31 body damage and 200 HP reference times: https://metabot.gg/en/apex-legends/weapons
  // Preferred range and handling are coaching suggestions, not measured recoil values.
  const matchupData=[
    ["Havoc","20",null,"Mid","Hold down on wind-up"],
    ["Hemlok","21","1.33s","Mid","Reset each burst"],
    ["Nemesis","17",null,"Mid","Track the burst ramp"],
    ["R-301","15","0.96s","Mid","Smooth vertical pull"],
    ["Flatline","20","0.9s","Mid","Correct side drift"],
    ["Alternator","18","1.1s","Close","Gentle pull"],
    ["C.A.R.","13","0.97s","Close","Short sprays"],
    ["Prowler","16","1.12s","Close","Reset each burst"],
    ["R-99","12","0.89s","Close","Pull down early"],
    ["Volt","16","1s","Close","Smooth pull"],
    ["Devotion","16",null,"Close–mid","Pre-aim the ramp"],
    ["L-STAR","19","1s","Close–mid","Ease off before heat"],
    ["Spitfire","21","1s","Mid","Track side drift"],
    ["Rampage","29","1.2s","Mid","Pace your fire"],
    ["30-30 Repeater","43",null,"Mid–long","Recenter each shot"],
    ["Bocek Bow","35",null,"Mid–long","Hold full draw"],
    ["G7 Scout","33","1.46s","Mid–long","Tap in rhythm"],
    ["Triple Take","22×3","2s","Mid–long","Let spread tighten"],
    ["Charge Rifle","75",null,"Long","Lead the charge"],
    ["Kraber","150",null,"Long","Reacquire after bolt"],
    ["Longbow","60","2.31s","Long","Recenter after recoil"],
    ["Sentinel","70",null,"Long","Reacquire after bolt"],
    ["EVA-8","7×8","1.07s","Close","Track between shots"],
    ["Mastiff","19×5","1.82s","Close","Recenter on pump"],
    ["Mozambique","17×3","1.07s","Close","Keep spread centered"],
    ["Peacekeeper","11×9",null,"Close","Reset behind cover"],
    ["P2020","24","1.14s","Close","Pace each tap"],
    ["RE-45","14","1.08s","Close","Track the burst"],
    ["Wingman","45","1.43s","Mid","Let sights settle"]
  ];
  const intelNorm=s=>String(s||"").toLowerCase().replace(/[^a-z0-9]/g,"");
  function intelPlan(name) {
    return intelPlans[Object.keys(intelPlans).find(m=>intelNorm(m)===intelNorm(name))] || intelPlans.General;
  }
  function thirdPick(one,two,map) {
    if (!one || !two || one===two) return "Choose two different teammates.";
    const plan=intelPlan(map), selected=[one,two];
    const needs={rotate:"move the squad through a dangerous rotation",scout:"check a push before committing",hold:"secure the position after rotating",reset:"recover after a knock",pressure:"force enemies out of cover"};
    const missing=Object.keys(needs).filter(k=>!selected.some(n=>intelRoles[k].includes(n)));
    const pool=[...new Set([...plan.slice(0,3),"Newcastle","Sparrow","Wattson","Pathfinder","Bangalore"])];
    const ranked=pool.filter(n=>!selected.includes(n)).map(n=>{
      const role=missing.find(k=>intelRoles[k].includes(n));
      return {n,role,score:(role?6:0)+(plan.slice(0,3).includes(n)?3:0)+(role==="rotate"||role==="reset"?1:0)};
    }).sort((a,b)=>b.score-a.score);
    return ranked.slice(0,2).map(({n,role},i)=>(i?'Backup: ':'Pick: ')+n+" · "+needs[role]).join("\n");
  }
  function intelSnapshot(data,now,map) {
    const score=data?.global?.rank?.rankScore;
    if (score==null || String(score).trim()==="" || !Number.isFinite(Number(score))) throw Error("Ranked RP unavailable. Refresh My stats and try again.");
    const counters=journalReadings(data).filter(r=>["legend","account"].includes(r.kind) && !r.season &&
      ["Kills","Damage","Wins","Games played","Headshots"].includes(r.metric));
    return {at:now,map,rp:Number(score),counters};
  }
  function finishIntel(start,end) {
    const changes=[];
    for (const row of end.counters) {
      const prev=start.counters.find(old=>old.id===row.id);
      if (prev && row.value>prev.value) changes.push([row.who+" · "+row.metric,row.value-prev.value]);
    }
    return {at:end.at,map:start.map,minutes:Math.max(1,Math.round((end.at-start.at)/60000)),before:start.rp,net:end.rp-start.rp,changes};
  }
  function intelForecast(rp,target,reports) {
    if (!Number.isFinite(rp)) return "Refresh My stats to get a starting RP value.";
    const gap=target-rp;
    if (gap<=0) return "Goal reached. Set a higher RP target.";
    const recent=reports.slice(0,10);
    const base=num(gap)+" RP to go. ";
    if (recent.length<2) return base+"Finish two sessions for an estimate.";
    const average=recent.reduce((n,r)=>n+r.net,0)/recent.length;
    if (average<=0) return base+"Recent RP is flat or falling. No reliable ETA yet.";
    return base+"About "+Math.ceil(gap/average)+" sessions at +"+Number(average.toFixed(1))+" RP per session (last "+recent.length+").";
  }
  // Local nearest-neighbor model: prefer the same starting map and similar starting RP.
  function intelCoach(reports,map,rp,rows) {
    const top=rows.filter(r=>r.kind==="legend"&&!r.season&&r.metric==="Games played"&&r.value>0).sort((a,b)=>b.value-a.value)[0];
    const note=top?"Most recorded games on "+top.who+" ("+num(top.value)+"). ":"";
    const history=reports.filter(x=>Number.isFinite(x.before)&&Number.isFinite(x.net));
    if (history.length<3 || !Number.isFinite(rp)) {
      const rank=rows.find(r=>r.kind==="rank");
      const delta=rank && journalDelta(rank,7,Date.now());
      return note+(delta?"Your recorded 7-day RP change is "+(delta.change>0?"+":"")+num(delta.change)+". ":"")+
        (delta?.change<0?"Try one early rotation before taking a fight. ":"Set a fallback position before your first push. ")+
        "Finish three tracked sessions for personalized comparisons.";
    }
    const distance=x=>(intelNorm(x.map)===intelNorm(map)?0:2)+Math.abs(x.before-rp)/1000;
    const close=history.slice().sort((a,b)=>distance(a)-distance(b)).slice(0,3);
    const avg=Math.round(close.reduce((n,r)=>n+r.net,0)/3);
    const same=close.filter(x=>intelNorm(x.map)===intelNorm(map)&&map!=="General").length;
    return note+"Your three closest sessions averaged "+(avg>0?"+":"")+num(avg)+" RP. "+same+" started on this map. "+
      (avg<0?"For the next three matches, skip contested drops. Take one covered rotation before committing to a fight.":avg===0?"Break the tie by picking a safe exit before each push.":"Keep your opening route consistent. Try one change at a time and compare the next report.");
  }
  let intelBusy=false;
  const intelAcct=()=>getAccounts()[activeAcct] || getAccounts()[0];
  const intelKey=a=>"intel_sessions_"+journalKey(a);
  function intelLog(a) {
    const data=a&&!DEMO?loadJ(intelKey(a),{}):{};
    const reports=Array.isArray(data?.reports)?data.reports.filter(r=>r && Number.isFinite(r.at) &&
      Number.isFinite(r.before) && Number.isFinite(r.net) && Number.isFinite(r.minutes) &&
      typeof r.map==="string" && Array.isArray(r.changes) && r.changes.every(pair=>Array.isArray(pair)&&Number.isFinite(pair[1]))).slice(0,30):[];
    const log={reports};
    const s=data?.active;
    if (s && Number.isFinite(s.at) && Number.isFinite(s.rp) && typeof s.map==="string" && Array.isArray(s.counters)) log.active=s;
    if (Number.isInteger(data?.target) && data.target>0) log.target=data.target;
    return log;
  }
  function intelMap() {
    const c=apexData?.ranked?.current;
    return c?.map && secsLeft(c)>0 ? c.map : "General";
  }
  function intelSync() {
    const live=intelMap();
    const map=$("ix-map")?.value || live;
    const p=intelPlan(map);
    $("ix-title").textContent=map==="General"?"Choose a map":map;
    $("ix-status").textContent=$("ix-map").value?"PLANNING":live==="General"?"ROTATION UNAVAILABLE":"RANKED · "+formatLeft(secsLeft(apexData.ranked.current));
    $("ix-plan").textContent=p[5];
    $("ix-lineup").textContent=p.slice(0,3).join("  /  ");
    $("ix-pair").textContent=p[3]+" + "+p[4];
    $("ix-third").textContent=thirdPick($("ix-a").value,$("ix-b").value,map);
    const acct=intelAcct(), log=intelLog(acct), rows=acct?journalSorted(acct):[];
    const rp=rows.find(r=>r.kind==="rank")?.value;
    $("ix-coach").textContent=intelCoach(log.reports,map,rp,rows);
  }
  function intelCompare() {
    const a=matchupData.find(g=>g[0]===$("ix-gun-a").value), b=matchupData.find(g=>g[0]===$("ix-gun-b").value);
    if (a===b) { $("ix-results").textContent="Select two different weapons."; return; }
    const kit=g=>apexArmory().find(k=>k[0]===g[0])[2];
    $("ix-results").innerHTML=[["Body hit",a[1],b[1]],["200 HP",a[2]||"Variable",b[2]||"Variable"],["Range",a[3],b[3]],["Recoil / aim",a[4],b[4]],["Setup",kit(a),kit(b)]].map(([title,x,y])=>
      '<div class="ix-duel"><small>'+esc(title)+'</small><span>'+esc(x)+'</span><span>'+esc(y)+'</span></div>').join("");
  }
  function intelDraw() {
    const acct=intelAcct(), log=intelLog(acct), rows=acct?journalSorted(acct):[];
    const rank=rows.find(r=>r.kind==="rank");
    const label=acct?intelKey(acct):"";
    if ($("ix-profile").dataset.key!==label) {
      $("ix-profile").dataset.key=label;
      $("ix-message").textContent="";
    }
    $("ix-profile").textContent=acct?acct.name+" · "+acct.platform:"Set up My stats";
    $("ix-rp").textContent=rank?num(rank.value)+" RP · "+journalDate(rank.at):"No RP saved";
    $("ix-session").disabled=intelBusy || !acct || DEMO || !apexReady();
    $("ix-session").textContent=intelBusy?"Syncing…":log.active?"End session":"Start session";
    $("ix-summary").textContent=DEMO?"Session logging is off in demo mode.":!acct?"Add an account in My stats to track sessions.":!apexReady()?"Connect Apex to record a session.":log.active?
      "Started "+new Date(log.active.at).toLocaleString()+" · "+log.active.map+" · "+num(log.active.rp)+" RP":"Start before you queue. End after the lobby stats update.";
    if (document.activeElement!==$("ix-target")) $("ix-target").value=log.target || 12000;
    $("ix-eta").textContent=intelForecast(rank?.value,Number($("ix-target").value),log.reports);
    $("ix-history").innerHTML=log.reports.map((r,i)=>'<details '+(i===0?'open':'')+'><summary>'+esc(journalDate(r.at))+' · '+esc(r.map)+' · '+(r.net>0?"+":"")+num(r.net)+' RP</summary><p>'+num(r.before)+' → '+num(r.before+r.net)+' RP · '+num(r.minutes)+' min</p><p>'+
      (r.changes.length?r.changes.map(([k,v])=>esc(k)+' +'+num(v)).join(' · '):"No increases in matching public counters.")+'</p></details>').join("") || '<p>Your first report appears when you end a session.</p>';
    intelSync();
  }
  async function toggleIntelSession() {
    const acct=intelAcct();
    if (!acct || intelBusy || DEMO || !apexReady()) return;
    const key=intelKey(acct), start=intelLog(acct).active;
    intelBusy=true; $("ix-message").textContent=""; intelDraw();
    try {
      const data=await fetchStats(acct,true);
      const snap=intelSnapshot(data,Date.now(),intelMap()), log=intelLog(acct);
      if (log.active?.at!==start?.at) throw Error("Session changed. Please try again.");
      if (start) {
        log.reports=[finishIntel(start,snap),...log.reports].slice(0,30);
        delete log.active;
      } else log.active=snap;
      saveJ(key,log);
      if (start && intelAcct() && intelKey(intelAcct())===key) $("ix-reports").open=true;
      $("ix-message").textContent=acct.name+(start?" · Report saved.":" · Session started.");
    } catch(e) {
      $("ix-message").textContent=(e.message||"Sync failed.")+" Session unchanged.";
    } finally { intelBusy=false; intelDraw(); }
  }
  function initIntel() {
    const options=xs=>xs.map(x=>'<option>'+esc(x)+'</option>').join("");
    $("ix-map").innerHTML='<option value="">Live rotation</option>'+options(Object.keys(intelPlans).filter(k=>k!=="General"));
    for (const id of ["ix-a","ix-b"]) {
      $(id).innerHTML='<option value="">Choose legend</option>'+options(Object.values(intelRoles).flat().sort());
      $(id).onchange=intelSync;
    }
    $("ix-map").onchange=intelSync;
    for (const id of ["ix-gun-a","ix-gun-b"]) {
      $(id).innerHTML=options(matchupData.map(x=>x[0]).sort());
      $(id).onchange=intelCompare;
    }
    $("ix-gun-a").value="Prowler"; $("ix-gun-b").value="R-99";
    $("duel-refresh").onclick=()=>renderDuel(true);
    $("ix-session").onclick=toggleIntelSession;
    $("ix-profile").onclick=()=>switchApexPane("stats");
    $("ix-goal").onsubmit=e=>{
      e.preventDefault();
      const a=intelAcct(), target=Number($("ix-target").value);
      if (!a || DEMO) { $("ix-eta").textContent="Choose an account in My stats first."; return; }
      if (!Number.isInteger(target)||target<1||target>999999) return;
      try {saveJ(intelKey(a),{...intelLog(a),target}); intelDraw();}
      catch (_) {$("ix-eta").textContent="Could not save this goal on this device.";}
    };
    const more=$("ix-more");
    $("ix-open").onclick=()=>more.showModal();
    $("ix-close").onclick=()=>more.close();
    more.addEventListener("click",e=>{ if (e.target===more || e.target.closest("button")) more.close(); });
    document.querySelectorAll("[data-ix-pane]").forEach(b=>b.onclick=()=>switchApexPane(b.dataset.ixPane));
    intelCompare(); intelDraw();
  }

  // Head-to-head. Only compare rates from a single refresh of the same scope.
  function duelReadings(data) {
    return journalReadings(data).filter(x=>x.kind!=="other");
  }
  function duelHistory(accounts,now) {
    const histories=accounts.map(acct=>loadJ(rpKey(acct),{}));
    const days=Object.keys(histories[0]).filter(k=>k>=historyStart(now,30) && k<=dayKey(new Date(now)) &&
      /^\d{4}-\d\d-\d\d$/.test(k) && histories.every(h=>Number.isFinite(h[k]) && h[k]>=0)).sort();
    if (days.length<2) return null;
    const first=days[0],last=days[days.length-1];
    return {first,last,n:days.length,net:histories.map(h=>h[last]-h[first]),peak:histories.map(h=>Math.max(...days.map(k=>h[k])))};
  }
  function duelRates(left,right) {
    const common=[];
    for (const a of left) {
      if (a.kind==="weapon" || !(["Win rate","K/D","KDA","Top 5 rate"].includes(a.metric)||a.metric.endsWith("/game"))) continue;
      const b=right.find(x=>x.id===a.id);
      if (!b) continue;
      const precision=["Win rate","Top 5 rate","Damage/game"].includes(a.metric)?1:2;
      common.push({row:a,values:[a,b].map(x=>Number(x.value.toFixed(precision)))});
    }
    return common.sort((a,b)=>Number(b.row.kind==="account")-Number(a.row.kind==="account")||b.row.season-a.row.season);
  }
  function duelPace(logs,now) {
    const sets=logs.map(log=>log.reports.filter(r=>r.at>=now-30*86400000 && r.at<=now && r.minutes>0)
      .sort((a,b)=>b.at-a.at));
    const n=Math.min(10,sets[0].length,sets[1].length);
    if (n<3) return null;
    const samples=sets.map(set=>set.slice(0,n));
    const values=sets.map(set=>{
      const games=set.slice(0,n);
      const net=games.reduce((sum,r)=>sum+r.net,0);
      return Math.round(60*net/games.reduce((sum,r)=>sum+r.minutes,0));
    });
    return {n,values,average:samples.map(s=>Math.round(s.reduce((v,r)=>v+r.net,0)/n)),
      positive:samples.map(s=>Math.round(100*s.filter(r=>r.net>0).length/n)),
      best:samples.map(s=>Math.max(...s.map(r=>r.net))) };
  }
  function duelBrief(names,rates,pace,rank) {
    // One shared scope, one measure per dimension. Never count missing data or totals.
    const groups=new Map();
    for (const rate of rates) {
      const r=rate.row, key=JSON.stringify([r.kind,r.who.toLowerCase(),r.season]);
      if (!groups.has(key)) groups.set(key,{key,r,metrics:new Map()});
      groups.get(key).metrics.set(r.metric,rate);
    }
    const options=[...groups.values()].map(group=>{
      const get=k=>group.metrics.get(k);
      const chosen=[get("Win rate")||get("Top 5 rate"),get("Damage/game"),get("K/D")||get("Kills/game")||get("KDA")].filter(Boolean);
      return {...group,chosen};
    }).filter(g=>g.chosen.length).sort((a,b)=>
      Number(b.r.kind==="account")-Number(a.r.kind==="account") ||
      Number(!b.r.season)-Number(!a.r.season) || b.r.season-a.r.season ||
      b.chosen.length-a.chosen.length || a.key.localeCompare(b.key));
    if (!options.length) {
      if (pace && pace.values[0]!==pace.values[1]) {
        const i=Number(pace.values[1]>pace.values[0]);
        return names[i]+" has the better RP pace: "+num(pace.values[i])+" vs "+num(pace.values[1-i])+" RP/hour over "+pace.n+" sessions each. No matching combat rates yet.";
      }
      if (rank.every(Number.isFinite)) {
        const i=Number(rank[1]>rank[0]);
        return (rank[0]===rank[1]?"Ranked points are tied.":names[i]+" is ahead by "+num(Math.abs(rank[0]-rank[1]))+" RP.")+" No shared performance rates yet to compare how you play.";
      }
      return "Too little shared data to call it. Refresh both profiles with matching BR trackers.";
    }
    const {r,chosen}=options[0];
    const scope=r.who+(r.season?" S"+r.season:" BR");
    const wins=[[],[]];
    for (const m of chosen) if (m.values[0]!==m.values[1]) wins[Number(m.values[1]>m.values[0])].push(m);
    const describe=(m,i)=>m.row.metric+" ("+journalNumber(m.row,m.values[i])+" vs "+journalNumber(m.row,m.values[1-i])+")";
    if (!wins[0].length && !wins[1].length) return scope+" · Tied on "+chosen.map(m=>m.row.metric).join(", ")+".";
    if (wins[0].length && wins[1].length) return scope+" · Split result. "+names[0]+" leads on "+describe(wins[0][0],0)+" and "+names[1]+" on "+describe(wins[1][0],1)+".";
    const i=wins[1].length?1:0;
    return scope+" · "+names[i]+" leads on "+wins[i].slice(0,2).map(m=>describe(m,i)).join(" and ")+(chosen.length===1?". Only one shared measure here.":".");
  }

  function duelBoard(accounts,profiles,now=Date.now()) {
    const names=accounts.map(a=>a.name);
    const ids=profiles.map(d=>d?.global?.uid);
    if (journalKey(accounts[0])===journalKey(accounts[1]) ||
        (ids[0] && ids[1] && String(ids[0])===String(ids[1]) && accounts[0].platform===accounts[1].platform))
      return '<p>Both slots point to the same profile. Choose a different second account in My stats.</p>';
    const rows=profiles.map(d=>d?duelReadings(d):[]);
    const rank=rows.map(list=>list.find(r=>r.kind==="rank")?.value);
    const rates=duelRates(...rows);
    const pace=duelPace(accounts.map(intelLog),now);
    const leader=vs=>vs[0]===vs[1]?-1:vs[0]>vs[1]?0:1;
    const title=rank.every(Number.isFinite) ? leader(rank)<0?"Tied on RP":
      names[leader(rank)]+" leads by "+num(Math.abs(rank[0]-rank[1]))+" RP":"Rank comparison pending";
    function line(label,vs,format=num,score=true) {
      const lead=score && vs.every(Number.isFinite)?leader(vs):-1;
      const side=i=>'<b class="'+(i===lead?'duel-lead':'')+'">'+(vs[i]==null?'—':(i===lead?'▲ ':'')+esc(format(vs[i])))+'</b>';
      return '<div class="duel-row">'+side(0)+'<span>'+esc(label)+'</span>'+side(1)+'</div>';
    }
    const brief=duelBrief(names,rates,pace,rank);
    let html='<section class="meta-card"><small class="duel-label">JARVIS · MATCHUP BRIEF</small><p style="font-size:15px;color:var(--text)">'+esc(brief)+'</p></section>'+
      '<section class="meta-card"><small class="duel-label">HEAD TO HEAD · '+(DEMO?"DEMO":"RANKED")+'</small><h3>'+esc(title)+'</h3>'+
      '<div class="duel-names">'+accounts.map((acct,i)=>'<div><strong>'+esc(acct.name)+'</strong><small>'+esc(acct.platform)+' · '+
        (profiles[i]?esc([profiles[i].global?.rank?.rankName,profiles[i].global?.rank?.rankDiv].filter(Boolean).join(" ")||"Profile loaded"):"Refresh unavailable")+'</small></div>').join("")+'</div>'+
      line("Current RP",rank)+'<p>▲ Higher value · A dash means the tracker did not return a value.</p></section>';
    html+='<section class="meta-card"><h3>Recent form</h3>';
    const signed=v=>(v>0?"+":"")+num(v);
    const observed=duelHistory(accounts,now);
    if (observed) {
      html+=line("RP change",observed.net,signed)+line("Peak RP",observed.peak)+
        '<p>'+observed.n+' shared dates in the past 30 days · '+observed.first+' to '+observed.last+'. Last reading each day. Rank resets count.</p>';
    }
    if (pace) {
      html+=line("RP / hour",pace.values,signed)+line("Avg RP / session",pace.average,signed)+
        line("Positive sessions",pace.positive,v=>v+"%")+line("Best session RP change",pace.best,signed)+
        '<p>'+esc(leader(pace.values)===-1?"Same pace":names[leader(pace.values)]+" has the higher RP pace")+
        ' · Last '+pace.n+' sessions each within 30 days. Includes losses and time between Start and End.</p>';
    } else html+='<p>Log at least three sessions each in Intel on this device to compare RP per hour. Select the right account before starting each session.</p>';
    html+='</section><section class="meta-card"><h3>Performance</h3>';
    if (rates.length) {
      const scopes=new Map();
      for (const {row,values} of rates) {
        const scope=row.who+(row.season?" · Season "+row.season:" · BR");
        if (!scopes.has(scope)) scopes.set(scope,[]);
        scopes.get(scope).push(line(row.metric,values,n=>journalNumber(row,n)));
      }
      let first=true;
      for (const [scope,parts] of scopes) {
        html+='<details '+(first?"open":"")+'><summary>'+esc(scope)+'</summary>'+parts.join("")+'</details>';
        first=false;
      }
      html+='<p>Only matching account or legend stats for the same season or lifetime scope. KDA = (kills + assists) / deaths. Small samples can skew rates.</p>';
    } else html+='<p>No matching rates yet. Try equipping BR Damage, BR Games Played and BR Wins for the same legend on both accounts, if available. Refresh each profile in the lobby.</p>';
    html+='</section>';
    html+='<details class="meta-card"><summary>How to unlock more stats</summary><p>On both profiles, select the same legend and equip matching BR trackers. Try Games Played + Kills + Damage for per-game performance, or Kills + Assists + Deaths for KDA if available. Tap Refresh. Jarvis only divides counters from the same profile update.</p></details>';
    const totals=accounts.map((acct,i)=>{
      const all=new Map(journalLoad(acct).map(r=>[r.id,r]));
      for (const r of rows[i]) all.set(r.id,r);
      return all;
    });
    const shared=[...totals[0].values()].filter(r=>["Kills","Wins","Games played","Damage","Headshots","Assists","Knockdowns","Revives","Respawns","Top 5s"].includes(r.metric) && totals[1].has(r.id))
      .sort((a,b)=>journalTitle(a).localeCompare(journalTitle(b)));
    if (shared.length) {
      html+='<details class="meta-card"><summary>Shared totals ('+shared.length+')</summary><p>Last observed totals reflect playtime. Saved readings may be from different days.</p>';
      for (const r of shared) {
        const pair=totals.map(m=>m.get(r.id));
        html+=line(journalTitle(r),pair.map(x=>x.value),num,false);
        if (pair.some(x=>x.at)) html+='<p>'+pair.map(x=>x.at?'Saved '+esc(journalDate(x.at)):'Profile').join(" / ")+'</p>';
      }
      html+='</details>';
    }
    return html+'<p>Rank, pace and performance measure different things. Jarvis keeps them separate. <a href="https://apexlegendsstatus.com" target="_blank" rel="noopener">Data provided by Apex Legends Status</a></p>';
  }
  let duelRequest=0;
  async function renderDuel(force=false) {
    const token=++duelRequest, box=$("duel-content"), all=getAccounts();
    if (all.length<2) {box.innerHTML="<p>Add a second profile in My stats to compare.</p>";return;}
    const pair=activeAcct===1?[all[1],all[0]]:[all[0],all[1]];
    box.textContent="Checking both profiles…";
    const results=apexReady()?await Promise.allSettled(pair.map(a=>fetchStats(a,force))):[];
    if (token!==duelRequest || apexPane!=="compare") return;
    const profiles=pair.map((_,i)=>results[i]?.value||null);
    box.innerHTML=duelBoard(pair,profiles);
    if (profiles.includes(null)) box.insertAdjacentHTML("beforeend",'<p>Some live stats are unavailable. Check My stats for each account, then tap ↻ to retry both. Saved history stays available.</p>');
  }

  function switchApexPane(name) {
    apexPane = name;
    if (name === "intel") intelDraw();
    if (name === "compare") renderDuel();
    if (name === "maps") document.querySelector("#meta-box .ji")?.syncMap?.();
    document.querySelectorAll(".seg-btn[data-apex]").forEach((b) => b.classList.toggle("active", b.dataset.apex === name));
    document.querySelectorAll(".apex-pane").forEach((p) => p.classList.toggle("active", p.id === "apex-pane-" + name));
    if (name === "stats") renderStatsPane();
    if (name === "servers" && !serversLoadedAt) loadServers();
    if (name === "news" && !newsLoadedAt) loadNews();
    if (name === "news") { renderSteamNews(); loadSteamNews().then(renderSteamNews); }
    if (name === "squad") renderSquad();
  }
  function apexReady() { return DEMO || !!APEX_KEY; }
  function needKey(box) {
    box.innerHTML = '<p class="hint">Paste your Apex key at the top first.</p>';
  }
  const esc = (t) => String(t == null ? "" : t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // Feeds are written by other people: only open real web links, never code.
  const safeLink = (u) => (/^https:\/\//i.test(String(u || "")) ? String(u) : "#");
  const safeImg = (u) => (/^(https:\/\/|(?![a-z][a-z0-9+.-]*:|\/\/))/i.test(String(u || "")) ? encodeURI(String(u || "")).replace(/['()\\]/g, (c) => "%" + c.charCodeAt(0).toString(16)) : "");
  const openLink = (u) => { if (safeLink(u) !== "#") window.open(u, "_blank", "noopener"); };
  const num = (v) => (typeof v === "number" ? v.toLocaleString() : esc(v));

  // ---------- My stats ----------
  // Accounts are saved only on this phone: [{ name, platform }]
  function getAccounts() { try { return JSON.parse(localStorage.getItem("apex_accounts") || "[]"); } catch (_) { return []; } }
  function setAccounts(a) { localStorage.setItem("apex_accounts", JSON.stringify(a)); }
  let activeAcct = Number(localStorage.getItem("apex_active") || 0);
  let editingAcct = null; // index being added/edited, or null
  const statsCache = {};
  const pendingStats = new Map();

  function renderAcctSwitch() {
    const accts = getAccounts();
    const box = $("acct-switch");
    box.innerHTML = "";
    accts.forEach((a, i) => {
      const b = document.createElement("button");
      b.className = "acct-btn" + (i === activeAcct && editingAcct === null ? " active" : "");
      b.textContent = a.name + " · " + a.platform;
      b.onclick = () => { activeAcct = i; localStorage.setItem("apex_active", i); editingAcct = null; renderStatsPane(); };
      box.appendChild(b);
    });
    if (accts.length < 2) {
      const add = document.createElement("button");
      add.className = "acct-btn add";
      add.textContent = "+ Add account";
      add.onclick = () => { editingAcct = accts.length; renderStatsPane(); };
      box.appendChild(add);
    }
  }

  // Keep identifiers as strings: Steam-linked IDs can exceed JS safe integers.
  function apexProfileLink(acct) {
    if (!/^(PC|PS4|X1|SWITCH)$/.test(acct.platform) ||
        typeof acct.uid !== "string" || !/^[1-9]\d{0,19}$/.test(acct.uid)) return "";
    return "https://apexlegendsstatus.com/profile/uid/" + acct.platform + "/" + acct.uid;
  }
  function apexAccount(name, platform, input) {
    name = name.trim();
    input = input.trim();
    if (!input && /^https?:\/\//i.test(name)) { input = name; name = ""; }
    if (!input) {
      if (!name) throw Error("Enter an EA name or paste a profile link.");
      return { name, platform };
    }
    let uid = input;
    if (!/^\d+$/.test(input)) {
      const match = input.match(/^https:\/\/(?:www\.)?apexlegendsstatus\.com\/profile\/uid\/(PC|PS4|X1|SWITCH)\/([1-9]\d{0,19})\/?(?:[?#].*)?$/i);
      if (!match) throw Error("Copy the Apex Legends Status profile link containing /profile/uid/.");
      platform = match[1].toUpperCase();
      uid = match[2];
    }
    if (!apexProfileLink({platform,uid})) throw Error("Check the numeric player ID and platform.");
    return {name:name || "Player · " + uid.slice(-4), platform, uid};
  }
  function apexLookup(acct) {
    if (acct.uid && !apexProfileLink(acct)) throw Error("Check your saved profile link.");
    return "/bridge?" + (acct.uid ? "uid=" + acct.uid : "player=" + encodeURIComponent(acct.name)) +
      "&platform=" + encodeURIComponent(acct.platform);
  }
  function profileButton(acct) {
    const link = apexProfileLink(acct);
    return link ? '<a class="row-link" target="_blank" rel="noopener noreferrer" href="'+link+'">Open tracker profile ↗</a>' : "";
  }

  function renderAcctForm(box, idx) {
    const accts = getAccounts();
    const cur = accts[idx] || { name: "", platform: "PC" };
    box.innerHTML =
      '<form class="form-col" id="acct-form">' +
        '<label>EA name or label for a linked profile</label>' +
        '<input id="acct-name" type="text" autocomplete="off" autocapitalize="off" placeholder="EA name">' +
        '<label for="acct-profile">Apex Legends Status link or UID (optional)</label>' +
        '<input id="acct-profile" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Paste your profile link">' +
        '<p class="meta-src">A link sets the platform and overrides name search. Clear it to search by EA name.</p>' +
        '<p id="acct-alert" role="alert" hidden></p>' +
        '<label>Platform</label>' +
        '<select id="acct-plat"><option value="PC">PC</option><option value="PS4">PlayStation</option><option value="X1">Xbox</option><option value="SWITCH">Switch</option></select>' +
        '<div class="form-row"><button class="btn-red" style="flex:1" type="submit">Save</button>' +
        (accts[idx] ? '<button type="button" class="acct-btn" id="acct-del">Remove</button>' : "") +
        (accts.length ? '<button type="button" class="acct-btn" id="acct-cancel">Cancel</button>' : "") + '</div>' +
      '</form>';
    $("acct-name").value = cur.name;
    $("acct-profile").value = apexProfileLink(cur);
    $("acct-plat").value = cur.platform;
    $("acct-form").onsubmit = (e) => {
      e.preventDefault();
      const list = getAccounts();
      try {
        list[idx] = apexAccount($("acct-name").value, $("acct-plat").value, $("acct-profile").value);
      } catch (error) {
        $("acct-alert").textContent = error.message;
        $("acct-alert").hidden = false;
        return;
      }
      setAccounts(list);
      activeAcct = idx; localStorage.setItem("apex_active", idx);
      editingAcct = null;
      renderStatsPane();
    };
    if ($("acct-del")) $("acct-del").onclick = () => {
      const list = getAccounts(); list.splice(idx, 1); setAccounts(list);
      activeAcct = 0; localStorage.setItem("apex_active", 0); editingAcct = null; renderStatsPane();
    };
    if ($("acct-cancel")) $("acct-cancel").onclick = () => { editingAcct = null; renderStatsPane(); };
  }

  async function fetchStats(acct, force = false) {
    const k = apexLookup(acct);
    if (!force && statsCache[k] && Date.now() - statsCache[k].at < 2 * 60 * 1000) return statsCache[k].data;
    const ticket = {};
    pendingStats.set(k,ticket);
    let data;
    if (DEMO) {
      data = { global: { name: acct.name, level: 312, rank: { rankName: "Diamond", rankDiv: 3, rankScore: 11240 } },
        realtime: { isOnline: 0, currentStateAsText: "Offline" },
        legends: { selected: { LegendName: "Pathfinder", data: [{ name: "BR Kills", value: 4821 }, { name: "BR Damage", value: 1203344 }, { name: "BR Wins", value: 377 }] } } };
    } else {
      try { data = await alsGet(k); }
      catch (error) { if (pendingStats.get(k)===ticket) pendingStats.delete(k); throw error; }
    }
    if (pendingStats.get(k)!==ticket) return data;
    pendingStats.delete(k);
    statsCache[k] = { at: Date.now(), data };
    rememberStats(acct,data);
    try { trackDay(acct, data); saveRpHist(acct, data); } catch (_) { /* live stats still work without storage */ }
    try { const dd = dayDelta(acct, data); if (dd && acct === (getAccounts()[activeAcct] || getAccounts()[0])) logDay((x) => { x.rp = dd.rp; }); } catch (_) {}
    return data;
  }

  // Remember the first RP we see each day, so we can show "+120 RP today".
  const killsOf = (d) => ((d.legends && d.legends.selected && d.legends.selected.data) || []).filter((t) => /kills/i.test(t.name)).reduce((s, t) => s + (Number(t.value) || 0), 0);
  function trackDay(acct, d) {
    const rp = d.global && d.global.rank && d.global.rank.rankScore;
    if (rp == null) return;
    const key = "apex_day_" + (acct.uid ? "uid:" + acct.uid : acct.name.toLowerCase()) + "_" + acct.platform;
    const today = new Date().toDateString();
    let rec = null;
    try { rec = JSON.parse(localStorage.getItem(key) || "null"); } catch (_) {}
    if (!rec || rec.date !== today) {
      rec = { date: today, rp, kills: killsOf(d), legend: d.legends && d.legends.selected && d.legends.selected.LegendName };
      if (DEMO) { rec.rp = rp - 135; rec.kills = killsOf(d) - 9; }
      localStorage.setItem(key, JSON.stringify(rec));
    }
  }
  function dayDelta(acct, d) {
    try {
      const rec = JSON.parse(localStorage.getItem("apex_day_" + (acct.uid ? "uid:" + acct.uid : acct.name.toLowerCase()) + "_" + acct.platform) || "null");
      if (!rec || rec.date !== new Date().toDateString()) return null;
      const rp = d.global.rank.rankScore - rec.rp;
      const sameLegend = rec.legend === (d.legends && d.legends.selected && d.legends.selected.LegendName);
      return { rp, kills: sameLegend ? killsOf(d) - rec.kills : null };
    } catch (_) { return null; }
  }
  let lastDelta = null;

  // Only compare counters from the same profile, scope, season and response.
  function detectedStats(d) {
    const legends = d.legends || {}, selected = legends.selected || {};
    const groups = new Map(), extras = new Map();
    const played = [];
    const names = {kills:"Kills", deaths:"Deaths", wins:"Wins", games:"Games played", matches:"Games played",
      gamesplayed:"Games played", matchesplayed:"Games played", headshots:"Headshots", damage:"Damage",
      assists:"Assists", knocks:"Knockdowns", knockdowns:"Knockdowns", revives:"Revives", alliesrevived:"Revives",
      respawns:"Respawns", alliesrespawned:"Respawns", top5s:"Top 5s", top5finishes:"Top 5s", top5placements:"Top 5s",
      damagedone:"Damage", damagedealt:"Damage", kd:"K/D", kdr:"K/D", kdratio:"K/D", winrate:"Win rate"};
    const current = selected.LegendName || selected.legendName;
    function read(scope, data) {
      if (!Array.isArray(data)) return;
      for (const t of data) {
        const raw = String(t?.value ?? "").trim();
        if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/.test(raw)) continue;
        const n = Number(raw.replace(/[,%]/g,""));
        if (!Number.isFinite(n)) continue;
        const label = String(t.name || t.key || "").trim();
        if (!label) continue;
        const clean = label.toLowerCase().replace(/[_:-]/g," ").replace(/\s+/g," ").trim();
        const global = /^(?:br )?(?:global|account)\b/.test(clean);
        const who = global || /^global$/i.test(scope) ? "Account" : scope;
        const season = clean.match(/\b(?:season|s)\s*(\d{1,3})\b/);
        const stat = clean.replace(/\b(?:season|s)\s*\d{1,3}\b/g,"").replace(/\b(?:global|career|account|br|battle royale|lifetime)\b/g,"").replace(/[^a-z0-9]/g,"");
        const metric = Object.prototype.hasOwnProperty.call(names,stat) ? names[stat] : null;
        if (!metric || (raw.endsWith("%") && metric!=="Win rate")) {
          if (!extras.has(who)) extras.set(who,new Map());
          extras.get(who).set(label,raw);
          continue;
        }
        const s = season ? Number(season[1]) : 0;
        if (metric==="Win rate" && (n>100 || (!raw.endsWith("%") && n>0 && n<=1))) continue;
        const id = JSON.stringify([who,s]);
        if (!groups.has(id)) groups.set(id,{who,s,stats:{}});
        const row = groups.get(id).stats;
        row[metric] = n;
      }
    }
    const all = legends.all || {};
    const entries = Object.entries(all);
    const canonical = name => /^global$/i.test(name) ? "Global" : String(name);
    for (const [name, info] of entries) {
      const who = canonical(info?.LegendName || info?.legendName || name);
      read(current && who.toLowerCase()===String(current).toLowerCase() ? current : who,Array.isArray(info) ? info : info?.data);
    }
    read("Global",d.global?.data);
    read("Global",legends.global?.data);
    read(canonical(current || "Selected legend"),selected.data);
    const rows = [...groups.values()].filter(r=>Object.keys(r.stats).length);
    for (const {who,s,stats:r} of rows) {
      if (r.Deaths>0 && r.Kills!=null) r["K/D"] ??= r.Kills/r.Deaths;
      if (r["Games played"]>0 && r.Wins!=null && r.Wins<=r["Games played"])
        r["Win rate"] ??= 100*r.Wins/r["Games played"];
      const games=r["Games played"];
      if (games>0) {
        for (const k of ["Kills","Damage","Headshots","Assists","Knockdowns","Revives","Respawns"])
          if (r[k]!=null) r[k+"/game"]=r[k]/games;
        if (r["Top 5s"]!=null && r["Top 5s"]<=games) r["Top 5 rate"]=100*r["Top 5s"]/games;
      }
      if (r.Deaths>0 && r.Kills!=null && r.Assists!=null) r.KDA=(r.Kills+r.Assists)/r.Deaths;
      if (!s && who!=="Account" && r["Games played"]>0) played.push([who,r["Games played"]]);
    }
    played.sort((a,b)=>b[1]-a[1]);
    rows.sort((a,b)=>Number(b.who==="Account")-Number(a.who==="Account") ||
      Number(b.who===current)-Number(a.who===current) || b.s-a.s);
    return {rows,extras,played};
  }

  // Local tracker journal. Never sum successive readings or combine different scopes.
  function journalKey(acct) {
    return "apex_journal_v1_" + acct.platform + "_" + (acct.uid ? "uid:"+acct.uid : "name:"+acct.name.toLowerCase());
  }
  function historyStart(now, days) {
    const d = new Date(now);
    d.setDate(d.getDate() - days + 1);
    return dayKey(d);
  }
  function cleanExtras(extras) {
    const result = new Map(), seen = new Set();
    for (const [who,items] of extras) for (const [label,value] of items) {
      if (/\b(?:3 strikes|three strikes|arenas?|mixtape|wildcard|control|gun run|team deathmatch|ltm|straight shot|solos?|knockout)\s*[:\-]/i.test(label)) continue;
      const id = JSON.stringify([label.trim().toLowerCase(),String(value).replace(/,/g,"")]);
      if (seen.has(id) && (who==="Account" || seen.has("global:"+id))) continue;
      seen.add(id);
      if (who==="Account") seen.add("global:"+id);
      if (!result.has(who)) result.set(who,new Map());
      result.get(who).set(label,value);
    }
    return result;
  }
  function journalReadings(d) {
    const {rows,extras} = detectedStats(d), list = new Map();
    function put(kind,who,metric,value,season=0) {
      if (!Number.isFinite(value) || value<0 || !who || who==="Selected legend") return;
      const id = JSON.stringify([kind,who.toLowerCase(),metric.toLowerCase(),season]);
      list.set(id,{id,kind,who,metric,value,season});
    }
    const rp=d.global?.rank?.rankScore;
    if (rp!=null && String(rp).trim()) put("rank","Ranked","RP",Number(rp));
    for (const {who,s,stats} of rows) for (const [key,value] of Object.entries(stats))
      put(who==="Account" ? "account" : "legend",who,key,value,s);
    const aliases = new Map();
    const clean = s=>s.toLowerCase().replace(/[^a-z0-9]/g,"");
    for (const [gun] of apexArmory()) aliases.set(clean(gun),gun);
    for (const [alias,gun] of [["car","C.A.R."],["3030","30-30 Repeater"],["bocek","Bocek Bow"],["vk47flatline","Flatline"],["m600spitfire","Spitfire"],["longbowdmr","Longbow"],["lstar emg","L-STAR"],["eva8auto","EVA-8"],["kraber50cal","Kraber"]]) aliases.set(clean(alias),gun);
    for (const [who,items] of cleanExtras(extras)) for (const [label,raw] of items) {
      const n=Number(raw.replace(/,/g,""));
      const m=label.match(/^(?:BR\s+)?(.+?)\s*(?:[:\-]\s*|\s+)(kills|games played|matches played|damage(?: dealt)?|headshots|wins)$/i);
      const gun=m && aliases.get(clean(m[1].replace(/\s+(?:assault rifle|rifle|smg|burst pdw|burst ar|carbine|lmg|shotgun|sniper|pistol)$/i,"")));
      if (gun) {
        const k=m[2].toLowerCase();
        put("weapon",gun,k.endsWith("played")?"Games played":k.startsWith("damage")?"Damage":k[0].toUpperCase()+k.slice(1),n);
      } else put("other",who,label,n);
    }
    return [...list.values()];
  }
  function journalLoad(acct) {
    if (DEMO) return [];
    const rows=loadJ(journalKey(acct),[]);
    return Array.isArray(rows) ? rows.filter(r=>r && typeof r.id==="string" && typeof r.who==="string" &&
      typeof r.metric==="string" && Number.isFinite(r.value) && Number.isFinite(r.peak) &&
      Number.isFinite(r.at) && Number.isFinite(r.peakAt) && Array.isArray(r.days) &&
      r.days.every(p=>Array.isArray(p) && /^\d{4}-\d\d-\d\d$/.test(p[0]) && p.slice(1).every(Number.isFinite) && p.length===5)) : [];
  }
  const journalErrors = new Set();
  function rememberStats(acct,d,now=Date.now()) {
    if (DEMO) return;
    const key=journalKey(acct);
    try {
      const today=dayKey(new Date(now)), cutoff=historyStart(now,90);
      const db=new Map(journalLoad(acct).map(r=>[r.id,r]));
      for (const r of db.values()) r.days=r.days.filter(p=>p[0]>=cutoff);
      for (const item of journalReadings(d)) {
        const r=db.get(item.id) || {...item,days:[],peak:item.value,peakAt:now};
        if (r.at>now) continue;
        r.at=now;
        r.value=item.value;
        if (r.value>r.peak) {r.peak=r.value; r.peakAt=now;}
        const point=r.days.find(p=>p[0]===today);
        if (point) {point[2]=r.value; point[4]=now;}
        else r.days.push([today,r.value,r.value,now,now]);
        db.set(r.id,r);
      }
      saveJ(key,[...db.values()]);
      journalErrors.delete(key);
    } catch (_) { journalErrors.add(key); }
  }
  function journalDelta(r,days,now) {
    const start=historyStart(now,days);
    const first=r.days.find(p=>p[0]>=start);
    if (!first || first[3]>=r.at) return null;
    return {change:r.value-first[1],from:first[3],to:r.at};
  }
  function journalTitle(r) {
    return r.who+(r.season?" · S"+r.season:"")+" · "+r.metric;
  }
  function journalNumber(r,v) {
    if (["Win rate","Top 5 rate"].includes(r.metric)) return v.toFixed(1)+"%";
    if (r.metric==="Damage/game") return v.toFixed(1);
    if (["K/D","KDA"].includes(r.metric)||r.metric.endsWith("/game")) return v.toFixed(2);
    return v.toLocaleString();
  }
  function journalDate(t) {
    return new Date(t).toLocaleDateString([], {month:"short",day:"numeric"});
  }
  function journalProgress(r,now=Date.now()) {
    const blocks=[[1,"Today"],[7,"7 days"],[30,"30 days"]].map(([days,label])=>{
      const delta=journalDelta(r,days,now);
      if (!delta) return '<div class="stat"><b>…</b><small>'+label+'</small></div>';
      const v=delta.change;
      return '<div class="stat '+(v>0?"up":v<0?"down":"")+'"><b>'+(v>0?"+":"")+
        (["Win rate","Top 5 rate"].includes(r.metric)?v.toFixed(1)+" pp":journalNumber(r,v))+'</b><small>'+label+'</small></div>';
    });
    return '<p class="meta-src">Last seen '+esc(new Date(r.at).toLocaleString())+'</p>'+
      '<div class="stat-grid session">'+blocks.join("")+'</div>'+
      '<p class="meta-src">Latest <b>'+journalNumber(r,r.value)+'</b> · Personal best <b>'+journalNumber(r,r.peak)+'</b> on '+esc(journalDate(r.peakAt))+'</p>'+
      '<p class="meta-src">Changes compare the first and last readings in each period. … needs two readings. A reset can lower a counter.</p>';
  }
  function journalBoard(rows,kind,metric) {
    const list=rows.filter(r=>r.kind===kind && !r.season && r.metric===metric && r.value>0)
      .sort((a,b)=>b.value-a.value || a.who.localeCompare(b.who));
    if (!list.length) return "";
    return '<p class="lab-h">'+(kind==="legend"?"LEGENDS":"WEAPONS")+' · '+metric.toUpperCase()+'</p>'+
      list.map((r,i)=>'<div style="margin:10px 0;overflow-wrap:anywhere"><b style="float:right;color:var(--accent)">'+num(r.value)+'</b>'+
        '<span>'+String(i+1).padStart(2,"0")+' · '+esc(r.who)+'</span> <small>'+esc(journalDate(r.at))+'</small>'+
        '<div style="height:4px;background:var(--line);margin-top:5px"><div style="height:100%;background:var(--accent);width:'+(100*r.value/list[0].value)+'%"></div></div></div>').join("");
  }
  function journalSorted(acct) {
    return journalLoad(acct).sort((a,b)=>b.at-a.at || Number(b.kind==="rank")-Number(a.kind==="rank") || journalTitle(a).localeCompare(journalTitle(b)));
  }
  function journalPanel(acct) {
    if (DEMO) return "";
    const rows=journalSorted(acct);
    const warning=journalErrors.has(journalKey(acct))?'<p role="alert">Could not save this refresh. Check available device storage.</p>':"";
    if (!rows.length) return warning;
    const boards=["legend","weapon"].map(kind=>["Games played","Kills"].map(metric=>journalBoard(rows,kind,metric)).join("")).join("");
    const saved=rows.map(r=>'<p style="overflow-wrap:anywhere"><b style="color:var(--accent)">'+journalNumber(r,r.value)+'</b> · '+esc(journalTitle(r))+' <small> · '+esc(journalDate(r.at))+'</small></p>').join("");
    return '<section class="legend-card" id="tracker-log">'+warning+
      '<p class="legend-name">Personal tracker</p><p class="meta-src">Saved on this device · '+rows.length+' counters · Updates when Jarvis fetches this profile.</p>'+
      '<label for="tracker-choice">Progress &amp; records</label>'+
      '<select id="tracker-choice" style="display:block;box-sizing:border-box;width:100%;min-height:44px;margin:8px 0;font-size:16px;color:inherit;background:var(--panel);border:1px solid var(--line);border-radius:10px">'+
      rows.map((r,i)=>'<option value="'+i+'">'+esc(journalTitle(r))+'</option>').join("")+'</select>'+
      '<div id="tracker-progress" aria-live="polite">'+journalProgress(rows[0])+'</div>'+
      (boards?'<details open><summary style="padding:12px 0">Legends &amp; weapons</summary><p class="meta-src">Only tracked counters. Kills and games played are ranked separately.</p>'+boards+'</details>':"")+
      '<details><summary style="padding:12px 0">All saved counters</summary>'+saved+'</details></section>';
  }
  function bindJournal(acct) {
    const choice=$("tracker-choice");
    if (!choice) return;
    const rows=journalSorted(acct);
    choice.onchange=()=>{
      const r=rows[Number(choice.value)];
      if (r) $("tracker-progress").innerHTML=journalProgress(r);
    };
  }

  function automaticStatsHtml(data) {
    const {rows,extras:rawExtras,played} = detectedStats(data);
    const extras=cleanExtras(rawExtras);
    const show = (metric,n) => journalNumber({metric},n);
    const cell = (name,value) => '<div class="stat" style="overflow-wrap:anywhere"><b>'+esc(value)+'</b><small>'+esc(name)+'</small></div>';
    const card = (title,content) => '<section class="legend-card"><p class="legend-name">'+esc(title)+'</p><div class="stat-grid" style="grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">'+content+'</div></section>';
    let html = '<p class="meta-src">AUTO · '+(DEMO ? "Demo data" : "Public Apex stats")+'</p>';
    const metrics=["K/D","Win rate","Damage/game","Kills/game","KDA","Top 5 rate","Headshots/game","Assists/game","Knockdowns/game","Revives/game","Respawns/game","Headshots","Kills","Wins","Games played","Deaths","Damage","Assists","Knockdowns","Revives","Respawns","Top 5s"];
    const best = new Map(), samples = new Map();
    for (const {who,s,stats} of rows) {
      const cells = metrics.filter(k=>stats[k]!=null).map(k=>{
        if (s && who==="Account" && ["K/D","Win rate","Headshots"].includes(k)) {
          samples.set(k,(samples.get(k)||0)+1);
          const prev=best.get(k);
          if (!prev || prev.value<stats[k]) best.set(k,{value:stats[k],season:s});
        }
        return cell(k,show(k,stats[k]));
      }).join("");
      html+=card(who+(s ? " · Season "+s : " · BR"),cells);
    }
    for (const [k,n] of samples) if (n<2) best.delete(k);
    if (best.size)
      html+=card("Best across detected seasons",[...best].map(([k,item])=>cell(k+" · S"+item.season,show(k,item.value))).join(""));
    if (played.length>1) {
      const leaders=played.filter(x=>x[1]===played[0][1]).map(x=>x[0]);
      html+='<p class="meta-src">Most played among '+played.length+' legends with game counts: '+esc(leaders.join(", "))+' · '+num(played[0][1])+' games</p>';
    }
    for (const [who,items] of extras) html+=card(who+" · Other public stats",[...items].map(([k,v])=>cell(k,v)).join(""));
    if (!rows.length && !extras.size) html+='<p class="meta-empty">No public stats found yet. Your rank is shown above.</p>';
    html+='<p class="meta-src">Only public counters are shown. For missing stats, equip the matching tracker in Apex, select that legend in the lobby, then refresh here. Full career and season history may stay private.</p>'+
      '<button type="button" class="acct-btn" id="stats-sync">Refresh stats</button> <a class="link" href="https://apexlegendsstatus.com" target="_blank" rel="noopener">Data provided by Apex Legends Status</a>';
    return html;
  }

  let statsRequest = 0;
  async function renderStatsPane(force = false) {
    const request = ++statsRequest;
    lastDelta = null;
    renderAcctSwitch();
    const box = $("stats-box");
    const accts = getAccounts();
    if (!apexReady()) {
      needKey(box);
      const saved=accts[activeAcct] || accts[0];
      if (saved) { box.insertAdjacentHTML("beforeend",journalPanel(saved)); bindJournal(saved); }
      return;
    }
    if (editingAcct !== null || !accts.length) { renderAcctForm(box, editingAcct !== null ? editingAcct : 0); return; }
    if (activeAcct >= accts.length) activeAcct = 0;
    const acct = accts[activeAcct];
    box.innerHTML = '<p class="hint">Loading ' + esc(acct.name) + '…</p>';
    try {
      const d = await fetchStats(acct, force);
      if (request !== statsRequest) return;
      const g = d.global || {}, r = g.rank || {}, rt = d.realtime || {};
      const online = rt.isOnline ? true : false;
      const rankTxt = r.rankName ? r.rankName + (r.rankDiv && r.rankName !== "Apex Predator" && r.rankName !== "Master" ? " " + r.rankDiv : "") : "Unranked";
      let html =
        '<div class="player-card">' +
          '<div class="rank-img"' + (r.rankImg ? ' style="background-image:url(\'' + safeImg(r.rankImg) + '\')"' : "") + '>' + (r.rankImg ? "" : "🏆") + '</div>' +
          '<div><p class="player-name">' + esc(g.name || acct.name) + '</p>' +
          '<p class="player-sub">Level ' + num(g.level) + ' · ' + esc(acct.platform) + '</p>' +
          '<p class="rank-line">' + esc(rankTxt) + (r.rankScore != null ? ' <span>' + num(r.rankScore) + ' RP</span>' : "") + '</p>' +
          '<p class="online' + (online ? " on" : "") + '"><i></i>' + esc(rt.currentStateAsText || (online ? "Online" : "Offline")) + '</p></div>' +
        '</div>';
      html += automaticStatsHtml(d) + profileButton(acct);
      const dd = dayDelta(acct, d);
      lastDelta = dd;
      if (dd) html += '<p class="meta-src">RP today: ' + esc(dd.rp) + '</p>';
      html += journalPanel(acct) + rpChart(acct);
      html += '<button class="link" id="acct-edit">Edit account</button>';
      box.innerHTML = html;
      bindJournal(acct);
      $("stats-sync").onclick = () => renderStatsPane(true);
      $("acct-edit").onclick = () => { editingAcct = activeAcct; renderStatsPane(); };
      return d;
    } catch (e) {
      if (request !== statsRequest) return;
      box.innerHTML = '<div class="meta-card"><p class="meta-title">Couldn\'t find stats</p><p class="meta-empty"></p><button class="link" id="acct-edit">Edit account</button></div>';
      box.insertAdjacentHTML("beforeend",profileButton(acct)+journalPanel(acct)+rpChart(acct));
      bindJournal(acct);
      box.querySelector(".meta-empty").textContent = e.message;
      $("acct-edit").onclick = () => { editingAcct = activeAcct; renderStatsPane(); };
    }
  }

  async function answerRank() {
    if (!apexReady()) { say("I need an Apex API key first."); return; }
    const accts = getAccounts();
    if (!accts.length) { switchTab("apex"); switchApexPane("stats"); say("Add your EA name in the My stats tab first."); return; }
    const acct = accts[activeAcct] || accts[0];
    try {
      const d = await fetchStats(acct);
      const r = (d.global && d.global.rank) || {};
      const dd = dayDelta(acct, d);
      if (r.rankName && currentTab === "jarvis") holo({ kicker: "PILOT RECORD", big: acct.name, sub: r.rankName + (r.rankDiv && !/master|predator/i.test(r.rankName) ? " " + r.rankDiv : ""),
        rows: [["RP", (r.rankScore || 0).toLocaleString()], ["TODAY", dd && dd.rp ? (dd.rp > 0 ? "+" : "") + dd.rp + " RP" : "no change", dd && dd.rp > 0 ? "ok" : dd && dd.rp < 0 ? "bad" : ""], ["LEVEL", String((d.global && d.global.level) || "?")]],
        open: () => { switchTab("apex"); switchApexPane("stats"); }, openLabel: "STATS" });
      say(r.rankName ? acct.name + " is " + r.rankName + (r.rankDiv && r.rankName !== "Apex Predator" && r.rankName !== "Master" ? " " + r.rankDiv : "") + " with " + (r.rankScore || 0).toLocaleString() + " RP." : acct.name + " is unranked right now.");
    } catch (e) { say("I couldn't get your stats: " + e.message); }
    if (currentTab !== "jarvis") { switchTab("apex"); switchApexPane("stats"); }
  }

  // ---------- Server status ----------
  let serversLoadedAt = 0, serversData = null;
  const SERVICE_NAMES = {
    Origin_login: "EA / Origin login", EA_novafusion: "EA servers", EA_accounts: "EA accounts",
    ApexOauth_Crossplay: "Crossplay login", selfCoreTest: "Apex Status site", otherPlatforms: "Console networks",
  };
  function statusClass(st) { st = String(st || "").toUpperCase(); return st === "UP" ? "up" : st === "SLOW" ? "slow" : st ? "down" : "slow"; }
  function worst(list) { return list.includes("down") ? "down" : list.includes("slow") ? "slow" : "up"; }

  async function loadServers() {
    const box = $("servers-box");
    if (!apexReady()) { needKey(box); return; }
    box.innerHTML = '<p class="hint">Loading…</p>';
    try {
      serversData = DEMO
        ? { Origin_login: { "US-East": { Status: "UP" }, "EU-West": { Status: "UP" } }, EA_novafusion: { "US-East": { Status: "UP" } }, EA_accounts: { "US-East": { Status: "SLOW" } }, ApexOauth_Crossplay: { "US-East": { Status: "UP" } }, otherPlatforms: { "Playstation-Network": { Status: "UP" }, "Xbox-Live": { Status: "UP" } } }
        : await alsGet("/servers");
      serversLoadedAt = Date.now();
      const rows = [];
      for (const [svc, regions] of Object.entries(serversData || {})) {
        if (!regions || typeof regions !== "object") continue;
        if (svc === "otherPlatforms") {
          for (const [plat, v] of Object.entries(regions)) rows.push({ name: plat.replace(/-/g, " "), cls: statusClass(v && v.Status) });
        } else if (SERVICE_NAMES[svc]) {
          const list = Object.values(regions).map((v) => statusClass(v && v.Status));
          if (list.length) rows.push({ name: SERVICE_NAMES[svc], cls: worst(list) });
        }
      }
      const overall = worst(rows.map((r) => r.cls));
      const label = { up: "Up", slow: "Slow", down: "Down" };
      box.innerHTML =
        '<p class="srv-summary">' + (overall === "up" ? "✅ Everything is up" : overall === "slow" ? "⚠️ Some things are slow" : "❌ Something is down") + '</p>' +
        rows.map((r) => '<div class="srv"><span>' + esc(r.name) + '</span><span class="srv-status ' + r.cls + '"><i></i>' + label[r.cls] + '</span></div>').join("");
      return overall;
    } catch (e) {
      box.innerHTML = '<p class="hint"></p>';
      box.firstChild.textContent = "Couldn't load server status: " + e.message;
    }
  }

  async function answerServers() {
    const overall = await loadServers();
    switchTab("apex"); switchApexPane("servers");
    if (overall) say(overall === "up" ? "Apex servers are up." : overall === "slow" ? "Some Apex services are slow right now." : "Something is down for Apex right now.");
    else say("I couldn't check the servers.");
  }

  // ---------- News ----------
  let newsLoadedAt = 0;
  async function loadNews() {
    const box = $("news-box");
    if (!apexReady()) { needKey(box); return; }
    box.innerHTML = '<p class="hint">Loading…</p>';
    const fallback = '<a class="row-link" href="https://www.ea.com/games/apex-legends/apex-legends/news" target="_blank" rel="noopener">📰 Official Apex news (EA) <span>↗</span></a>';
    try {
      const items = DEMO
        ? [{ title: "Season 31: Cipher patch notes", short_desc: "All the legend and weapon changes this season.", link: "#", img: "" }, { title: "New collection event", short_desc: "Limited-time mode and rewards.", link: "#", img: "" }]
        : await alsGet("/news?lang=en-US");
      newsLoadedAt = Date.now();
      if (!Array.isArray(items) || !items.length) throw new Error("no news");
      box.innerHTML = items.slice(0, 8).map((n) =>
        '<a class="news" target="_blank" rel="noopener" href="' + esc(safeLink(n.link)) + '">' +
          '<span class="news-img"' + (n.img ? ' style="background-image:url(\'' + safeImg(n.img) + '\')"' : "") + '></span>' +
          '<span><p class="news-title">' + esc(n.title) + '</p><p class="news-desc">' + esc(n.short_desc || "") + '</p></span>' +
        '</a>').join("") + fallback;
    } catch (_) {
      newsLoadedAt = Date.now();
      box.innerHTML = '<p class="hint">News isn\'t available from the free feed right now.</p>' + fallback;
    }
  }

  function showApexKeyForm() {
    const box = $("apex-key-box");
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
      $("apex-key-box").innerHTML = "";
      initApex();
    };
  }

  let apexStarted = false;
  function initApex() {
    renderMeta();
    document.querySelectorAll(".seg-btn[data-apex]").forEach((b) => { b.onclick = () => switchApexPane(b.dataset.apex); });
    $("apex-refresh").onclick = () => {
      if (apexPane==="intel") {
        if (apexReady()) {
          loadApex();
          const account=intelAcct();
          if (account) fetchStats(account,true).then(()=>{ $("ix-message").textContent="Stats refreshed."; intelDraw(); }).catch(e=>{ $("ix-message").textContent=e.message; });
        } else intelDraw();
      }
      else if (apexPane === "maps") loadApex();
      else if (apexPane === "stats") renderStatsPane(true);
      else if (apexPane === "compare") renderDuel(true);
      else if (apexPane === "servers") loadServers();
      else if (apexPane === "squad") renderSquad();
      else if (apexPane === "news") { loadNews(); loadSteamNews(true).then(renderSteamNews); }
      else loadNews();
    };
    if (!DEMO && !APEX_KEY) { showApexKeyForm(); needKey($("apex-modes")); return; }
    loadApex();
    if (apexStarted) return;
    apexStarted = true;
    setInterval(tickApex, 1000);
    setInterval(()=>{if(currentTab==="apex" && apexPane==="intel" && !document.hidden) intelSync();},30000);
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
    for (const pl of sortByFavourite(lists).slice(0, 8)) {
      const b = document.createElement("button");
      b.className = "pl";
      b.innerHTML = '<span class="pl-img"></span><span class="pl-name"></span>';
      if (pl.image) b.querySelector(".pl-img").style.backgroundImage = "url('" + safeImg(pl.image) + "')";
      b.querySelector(".pl-name").textContent = pl.name;
      b.onclick = () => run("play " + pl.name);
      grid.appendChild(b);
    }
  }

  function renderNowPlaying(item) {
    $("np-title").textContent = item ? item.name : "Nothing playing";
    $("np-artist").textContent = item ? (item.artists || []).map((a) => a.name).join(", ") : "Pick a playlist below";
    const art = $("np-art");
    const img = item && item.album && item.album.images && item.album.images.length ? item.album.images[0].url : "";
    art.style.backgroundImage = img ? "url('" + safeImg(img) + "')" : "";
    // Same cover, blurred, as the page background (like Spotify).
    $("art-bg-img").style.backgroundImage = img ? "url('" + safeImg(img) + "')" : "";
    art.textContent = img ? "" : "♫";
  }

  // ---------- devices (Spotify Connect) ----------
  const DEVICE_ICONS = { Computer: "💻", Smartphone: "📱", Tablet: "📱", Speaker: "🔊", CastAudio: "🔊", AVR: "🔊", TV: "📺", CastVideo: "📺", GameConsole: "🎮", Automobile: "🚗" };
  const devIcon = (t) => DEVICE_ICONS[t] || "🎧";
  const DEVICE_WORDS = [
    [/computer|pc|laptop|desktop|mac|windows/, "Computer"],
    [/phone|iphone|mobile/, "Smartphone"],
    [/ipad|tablet/, "Tablet"],
    [/tv|television/, "TV"],
    [/speaker|echo|alexa|sonos|google home|homepod/, "Speaker"],
    [/xbox|playstation|ps5|console/, "GameConsole"],
    [/car/, "Automobile"],
  ];

  let lastState = null;
  const DEMO_DEVICES = [
    { id: "1", name: "My iPhone", type: "Smartphone", is_active: true, supports_volume: false },
    { id: "2", name: "DESKTOP-PC", type: "Computer", is_active: false, supports_volume: true },
  ];

  function renderDeviceBtn(device) {
    $("device-icon").textContent = device ? devIcon(device.type) : "🔈";
    $("device-name").textContent = device ? device.name : "No device yet";
  }

  async function getDevices() {
    if (DEMO) return DEMO_DEVICES;
    const d = await spotify("GET", "/me/player/devices");
    return (d && d.devices) || [];
  }

  async function showDeviceList(open) {
    const list = $("device-list");
    const btn = $("device-btn");
    if (open === undefined) open = list.hidden;
    list.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (!open) return;
    list.innerHTML = '<p class="hint">Looking for your devices…</p>';
    try {
      const devices = await getDevices();
      list.innerHTML = "";
      for (const d of devices) {
        const row = document.createElement("button");
        row.className = "dev-row" + (d.is_active ? " active" : "");
        row.innerHTML = '<span class="device-icon"></span><span class="dev-name"></span><span class="dev-tag"></span>';
        row.children[0].textContent = devIcon(d.type);
        row.children[1].textContent = d.name;
        row.children[2].textContent = d.is_active ? "● Playing here" : "Tap to switch";
        row.setAttribute("aria-label", (d.is_active ? "Playing on " : "Switch to ") + d.name);
        row.onclick = () => transferTo(d);
        list.appendChild(row);
      }
      const help = document.createElement("p");
      help.className = "dev-help";
      help.textContent = devices.length
        ? "Don't see a device? Open the Spotify app on it once, then tap Switch again."
        : "No devices found. Open the Spotify app on your phone or computer, then tap Switch again.";
      list.appendChild(help);
    } catch (e) {
      list.innerHTML = '<p class="hint"></p>';
      list.firstChild.textContent = friendlyError(e);
    }
  }

  async function transferTo(device) {
    if (DEMO) { DEMO_DEVICES.forEach((d) => (d.is_active = d.id === device.id)); renderDeviceBtn(device); showDeviceList(false); say("Playing on " + device.name + "."); return; }
    try {
      await spotify("PUT", "/me/player", { device_ids: [device.id], play: true });
      renderDeviceBtn(device);
      showDeviceList(false);
      say("Playing on " + device.name + ".");
      setTimeout(refreshMusic, 1200);
    } catch (e) { say(friendlyError(e)); }
  }

  // "play on my computer" -> find the best device
  async function switchDeviceByWords(target) {
    const devices = await getDevices();
    if (!devices.length) { say("I can't see any devices. Open Spotify on the one you want first."); return; }
    let pick = null;
    for (const [re, type] of DEVICE_WORDS) {
      if (re.test(target)) { pick = devices.find((d) => d.type === type) || (type === "Smartphone" && devices.find((d) => d.type === "Tablet")); break; }
    }
    if (!pick) {
      let best = null;
      for (const d of devices) { const sc = similarity(target, d.name); if (!best || sc > best.sc) best = { d, sc }; }
      if (best && best.sc >= 0.45) pick = best.d;
    }
    if (!pick) { say("I couldn't find " + target + ". Open Spotify on it, then try again."); switchTab("music"); showDeviceList(true); return; }
    await transferTo(pick);
  }

  // Home-screen "now playing" card
  function renderGlanceMusic(item, isPlaying) {
    const card = $("glance-music");
    if (!item) { card.hidden = true; return; }
    card.hidden = false;
    $("gm-title").textContent = item.name + " · " + (item.artists || []).map((a) => a.name).join(", ");
    const img = item.album && item.album.images && item.album.images.length ? item.album.images[item.album.images.length - 1].url : "";
    $("gm-art").style.backgroundImage = img ? "url('" + safeImg(img) + "')" : "";
    $("gm-art").textContent = img ? "" : "♫";
    $("gm-play").textContent = isPlaying ? "⏸" : "▶";
  }

  // v22: soft player UI (icon state, shuffle/repeat, progress line)
  let npTick = null;
  const fmtMs = (ms) => { const t = Math.max(0, Math.floor((ms || 0) / 1000)); return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0"); };
  function setPlayerUI(st) {
    const playing = !!(st && st.is_playing);
    $("play-btn").classList.toggle("is-playing", playing);
    const sh = !!(st && st.shuffle_state);
    const rep = (st && st.repeat_state) || "off";
    $("shuffle-btn").classList.toggle("on", sh); $("shuffle-btn").setAttribute("aria-pressed", sh);
    $("repeat-btn").classList.toggle("on", rep !== "off"); $("repeat-btn").classList.toggle("one", rep === "track");
    $("repeat-btn").setAttribute("aria-pressed", rep !== "off");
    $("repeat-btn").setAttribute("aria-label", rep === "track" ? "Repeat: this song" : rep === "context" ? "Repeat: playlist" : "Repeat: off");
    const dur = st && st.item && st.item.duration_ms || 0;
    let pos = st && st.progress_ms || 0;
    const start = Date.now();
    const paint = () => {
      const p = Math.min(dur, pos + (playing ? Date.now() - start : 0));
      $("np-fill").style.width = dur ? (p / dur * 100).toFixed(2) + "%" : "0%";
      $("np-pos").textContent = fmtMs(p); $("np-dur").textContent = fmtMs(dur);
      const n1 = $("dash-n1"); if (n1) n1.setAttribute("transform", "rotate(" + (-120 + 240 * (dur ? p / dur : 0)).toFixed(1) + " 100 80)");
      const dp = $("dash-pos"); if (dp) dp.textContent = fmtMs(p) + " / " + fmtMs(dur);
      const led = $("dash-led"); if (led) led.classList.toggle("on", playing);
    };
    clearInterval(npTick); paint();
    if (playing && dur && !DEMO) npTick = setInterval(paint, 1000);
  }

  async function refreshMusic() {
    if (DEMO) {
      renderGlanceMusic({ name: "Blinding Lights", artists: [{ name: "The Weeknd" }], album: { images: [{ url: "demo-cover.png" }] } }, true);
      renderNowPlaying({ name: "Blinding Lights", artists: [{ name: "The Weeknd" }], album: { images: [{ url: "demo-cover.png" }] } });
      renderDeviceBtn(DEMO_DEVICES.find((d) => d.is_active));
      lastState = { is_playing: true, progress_ms: 83000, shuffle_state: true, repeat_state: "off", item: { duration_ms: 200000 } };
      setPlayerUI(lastState);
      renderPlaylists([{ name: "Gym" }, { name: "Chill Vibes" }, { name: "Road Trip" }, { name: "Late Night" }]);
      return;
    }
    if (!connected) return;
    try {
      const st = await spotify("GET", "/me/player");
      lastState = st;
      renderNowPlaying(st && st.item);
      renderGlanceMusic(st && st.item, st && st.is_playing);
      renderDeviceBtn(st && st.device);
      setPlayerUI(st);
      $("play-btn").setAttribute("aria-label", st && st.is_playing ? "Pause" : "Play");
      const dev = st && st.device;
      const slider = $("vol-slider");
      if (dev && dev.supports_volume !== false && dev.volume_percent != null) {
        slider.disabled = false; slider.value = dev.volume_percent; $("vol-note").hidden = true;
      } else if (dev) {
        slider.disabled = true; $("vol-note").hidden = false;
        $("vol-note").textContent = "Use the buttons on your " + (dev.type === "Smartphone" ? "phone" : "device") + " for volume here.";
      }
    } catch (_) {}
    try { renderPlaylists(await getPlaylists()); } catch (_) {}
  }

  // ---------- Apex meta (snapshot from meta.js) ----------
  // Ranked snapshot and loadout notes. Refresh from linked sources as a set.
  function apexArmory() {
    return [
      ["R-99","SMG","1× HCOG · laser sight · standard stock","mag"],
      ["C.A.R.","SMG","1× HCOG · standard stock · carry a spare ammo type","mag"],
      ["Alternator","SMG","1× HCOG · light mag · laser sight","stock"],
      ["Volt","SMG","1× HCOG · energy mag · standard stock","laser"],
      ["Peacekeeper","Shotgun","Iron sights · highest available shotgun bolt","none"],
      ["Mozambique","Shotgun","Akimbo · close range · keep both barrels trained on center mass","fixed"],
      ["R-301","AR","2× Bruiser · light mag · standard stock","barrel"],
      ["Nemesis","AR","2× Bruiser · energy mag · standard stock","barrel"],
      ["EVA-8","Shotgun","Iron sights · prioritize the shotgun bolt","none"],
      ["Havoc","AR","2× Bruiser · standard stock · prefire corners","mag"],
      ["Hemlok","AR","2× Bruiser · heavy mag · fight from cover","stock"],
      ["RE-45","Pistol","1× HCOG · prioritize close fights","none"],
      ["Mastiff","Shotgun","Iron sights · shotgun bolt · aim before firing","none"],
      ["Prowler","SMG","1× HCOG · purple laser sight · purple standard stock","mag"],
      ["Flatline","AR","2× Bruiser · heavy mag · short bursts at range","stock"],
      ["P2020","Pistol","Akimbo · light mag · hipfire up close","laser"],
      ["Wingman","Pistol","1× HCOG · keep the sight picture clear","mag"],
      ["L-STAR","LMG","2× Bruiser · standard stock · feather the trigger","none"],
      ["Devotion","LMG","2× Bruiser · standard stock · hold a lane","mag"],
      ["Spitfire","LMG","2× Bruiser · light mag · standard stock","barrel"],
      ["Sentinel","Sniper","4–8× optic · sniper mag · charge behind cover","none"],
      ["Kraber","Sniper","Integrated scope · take the opening shot","fixed"],
      ["Rampage","LMG","3× Ranger · heavy mag · carry a Thermite","barrel"],
      ["Bocek Bow","Marksman","3× Ranger · draw fully before peeking","none"],
      ["Charge Rifle","Sniper","4–8× optic · sniper stock · hold long angles","none"],
      ["30-30 Repeater","Marksman","3× Ranger · heavy mag · charge the first shot","none"],
      ["Triple Take","Marksman","3× Ranger · energy mag · let the choke settle","rapid"],
      ["G7 Scout","Marksman","3× Ranger · light mag · barrel stabilizer","rapid"],
      ["Longbow","Sniper","4–8× optic · sniper mag · barrel stabilizer","rapid"]
    ];
  }

  function mountPros(box,guns,reds) {
    const pane = box.closest(".apex-pane");
    if (!pane) return;
    const tab = [...document.querySelectorAll(".seg-btn[data-apex]")].find(b=>"apex-pane-"+b.dataset.apex===pane.id);
    if (!tab) return;
    if (!document.querySelector('[data-apex="pros"]')) {
      const b=document.createElement("button");
      b.type="button"; b.className="seg-btn"; b.dataset.apex="pros";
      b.textContent="Pros";
      tab.after(b);
      tab.parentElement.style.flexWrap="wrap";
    }
    let panel=document.getElementById("apex-pane-pros");
    if (!panel) {
      panel=document.createElement("div");
      panel.id="apex-pane-pros"; panel.className="apex-pane";
      pane.after(panel);
    }
    // ALS Y6 S2 playoffs finals. Unique players with >=60 seconds and share of gun time.
    const usage=[["Nemesis",59,34.4],["Prowler",57,19.2],["Triple Take",38,10.8],["Hemlok",29,6.2],["C.A.R.",47,5.5],["G7 Scout",18,4.3],["Longbow",20,3.3],["Charge Rifle",8,2.1],["Havoc",12,1.5],["Sentinel",9,1.4],["Volt",11,1.2],["Flatline",13,1.1],["Alternator",12,1.1],["Bocek Bow",7,1],["RE-45",10,0.9],["P2020",10,0.9],["Mastiff",10,0.9],["R-99",14,0.8],["Wingman",4,0.7],["R-301",3,0.7],["Kraber",5,0.6],["Rampage",4,0.4],["Peacekeeper",4,0.3],["30-30 Repeater",4,0.3],["L-STAR",4,0.2],["Mozambique",2,0.2],["EVA-8",1,0.1],["Spitfire",0,0.1]];
    const legends=[["Wattson",70],["Wraith",61],["Pathfinder",57],["Gibraltar",48],["Rampart",43],["Seer",41],["Alter",35],["Mad Maggie",32],["Sparrow",29],["Fuse",26],["Newcastle",26]];
    // Team, nine-game composition counts, players' most-held guns, team guns.
    // Source: https://apexlegendsstatus.com/algs/Y6-Split2/ALGS-Playoffs/Global/Finals/Finals
    const teams=[
      ["Team Falcons",[["Seer, Wattson, Wraith",2],["Bangalore, Catalyst, Sparrow",2],["Alter, Crypto, Seer",1],["Alter, Seer, Wattson",1],["Mad Maggie, Pathfinder, Wattson",1],["Gibraltar, Pathfinder, Wattson",1],["Fuse, Pathfinder, Sparrow",1]],[["FLCN Gild","Nemesis","Triple Take"],["FLCN ImperialHal","Nemesis","Hemlok"],["FLCN Wxltzy","Bocek","Nemesis"]],["Nemesis","Hemlok"]],
      ["AG GLOBAL",[["Alter, Crypto, Seer",1],["Alter, Newcastle, Wattson",1],["Newcastle, Rampart, Wraith",1],["Gibraltar, Wattson, Wraith",1],["Mad Maggie, Wattson, Wraith",1],["Gibraltar, Pathfinder, Wattson",1],["Gibraltar, Pathfinder, Rampart",1],["Gibraltar, Rampart, Valkyrie",1],["Lifeline, Rampart, Valkyrie",1]],[["AG jaguares1","Nemesis","Prowler"],["AG YanYa","Nemesis","Prowler"],["AG Neazul","Nemesis","Triple Take"]],["Nemesis","Prowler"]],
      ["Alliance",[["Alter, Crypto, Fuse",1],["Alter, Newcastle, Wattson",1],["Newcastle, Pathfinder, Rampart",1],["Pathfinder, Seer, Wattson",1],["Mad Maggie, Pathfinder, Wattson",1],["Gibraltar, Pathfinder, Wattson",1],["Gibraltar, Pathfinder, Rampart",1],["Gibraltar, Rampart, Valkyrie",1],["Bangalore, Catalyst, Sparrow",1]],[["ALL akku","Nemesis","Prowler"],["ALL Hakis","Nemesis","Prowler"],["ALL Unlucky","Hemlok","Prowler"]],["Nemesis","Prowler"]],
      ["Aurora",[["Mad Maggie, Pathfinder, Seer",2],["Alter, Crypto, Fuse",1],["Newcastle, Rampart, Valkyrie",1],["Mad Maggie, Pathfinder, Sparrow",1],["Pathfinder, Sparrow, Wattson",1],["Fuse, Pathfinder, Sparrow",1],["Gibraltar, Rampart, Valkyrie",1],["Bangalore, Fuse, Sparrow",1]],[["AURA Effect","Prowler","Triple Take"],["AURA ojrein","Nemesis","C.A.R."],["AURA Kazakh","Nemesis","Prowler"]],["Nemesis","Prowler"]],
      ["Crazy Thieves",[["Mad Maggie, Pathfinder, Seer",2],["Alter, Crypto, Seer",1],["Alter, Mad Maggie, Seer",1],["Mad Maggie, Pathfinder, Sparrow",1],["Gibraltar, Pathfinder, Wattson",1],["Fuse, Gibraltar, Pathfinder",1],["Gibraltar, Rampart, Wraith",1],["Bangalore, Catalyst, Sparrow",1]],[["CRT Koyful","Nemesis","Prowler"],["CRT Genburten","Nemesis","Prowler"],["CRT Phony","Triple Take","Prowler"]],["Nemesis","Prowler"]],
      ["Forged Wolves",[["Seer, Wattson, Wraith",2],["Gibraltar, Rampart, Wraith",2],["Alter, Catalyst, Crypto",1],["Alter, Seer, Wattson",1],["Mad Maggie, Wattson, Wraith",1],["Gibraltar, Wattson, Wraith",1],["Fuse, Rampart, Wraith",1]],[["FWG Dig","Triple Take","Prowler"],["FWG kaydnw","G7 Scout","Nemesis"],["FWG Dark","Nemesis","Triple Take"]],["G7 Scout","Nemesis"]],
      ["Gaimin Gladiators",[["Gibraltar, Rampart, Wraith",2],["Alter, Catalyst, Crypto",1],["Alter, Newcastle, Rampart",1],["Newcastle, Pathfinder, Rampart",1],["Pathfinder, Seer, Wattson",1],["Mad Maggie, Pathfinder, Wattson",1],["Gibraltar, Wattson, Wraith",1],["Catalyst, Fuse, Wraith",1]],[["GG Blasts","Longbow","Prowler"],["GG Lufka","Nemesis","Prowler"],["GG Zaine","Nemesis","Prowler"]],["Nemesis","Prowler"]],
      ["Geekay Esports",[["Alter, Crypto, Seer",1],["Alter, Newcastle, Seer",1],["Newcastle, Rampart, Wraith",1],["Pathfinder, Seer, Wattson",1],["Mad Maggie, Wattson, Wraith",1],["Gibraltar, Wattson, Wraith",1],["Fuse, Gibraltar, Pathfinder",1],["Bangalore, Gibraltar, Sparrow",1],["Fuse, Sparrow, Wraith",1]],[["GK Deeds","Triple Take","Nemesis"],["GK dooplex","Prowler","Triple Take"],["GK yJely","Nemesis","Prowler"]],["Nemesis","Prowler"]],
      ["KINOTROPE CLUB",[["Newcastle, Rampart, Wraith",2],["Gibraltar, Rampart, Wraith",2],["Alter, Catalyst, Crypto",1],["Seer, Wattson, Wraith",1],["Mad Maggie, Wattson, Wraith",1],["Catalyst, Fuse, Wraith",1],["Rampart, Sparrow, Wraith",1]],[["KNC chappy","Triple Take","Longbow"],["KNC Moyashii 9","C.A.R.","Nemesis"],["KNC DAMADAO","C.A.R.","Prowler"]],["C.A.R.","Triple Take"]],
      ["Ninjas in Pyjamas",[["Newcastle, Pathfinder, Seer",2],["Bangalore, Catalyst, Sparrow",2],["Alter, Crypto, Sparrow",1],["Pathfinder, Seer, Wattson",1],["Mad Maggie, Pathfinder, Wattson",1],["Gibraltar, Wattson, Wraith",1],["Fuse, Pathfinder, Sparrow",1]],[["NIP Vein","Hemlok","Prowler"],["NIP Kurev","Nemesis","Longbow"],["NIP cole","Nemesis","Prowler"]],["Nemesis","Prowler"]],
      ["PVISION",[["Seer, Wattson, Wraith",2],["Alter, Catalyst, Crypto",1],["Alter, Seer, Wattson",1],["Mad Maggie, Pathfinder, Wattson",1],["Gibraltar, Pathfinder, Wattson",1],["Fuse, Gibraltar, Pathfinder",1],["Gibraltar, Rampart, Wraith",1],["Bangalore, Catalyst, Sparrow",1]],[["PV KIND4","Triple Take","Prowler"],["PV IHenchman","Triple Take","G7 Scout"],["PV lighT","Nemesis","Hemlok"]],["Triple Take","Nemesis"]],
      ["REJECT",[["Alter, Catalyst, Crypto",1],["Alter, Mad Maggie, Wattson",1],["Newcastle, Rampart, Wraith",1],["Seer, Wattson, Wraith",1],["Mad Maggie, Wattson, Wraith",1],["Gibraltar, Wattson, Wraith",1],["Fuse, Gibraltar, Pathfinder",1],["Axle, Fuse, Gibraltar",1],["Axle, Bangalore, Vantage",1]],[["RC Axis","Nemesis","Triple Take"],["RC Euriece","Sentinel","Triple Take"],["RC 4rufa","Nemesis","Sentinel"]],["Nemesis","Sentinel"]],
      ["Sentinels",[["Catalyst, Crypto, Wraith",1],["Alter, Newcastle, Wattson",1],["Newcastle, Wattson, Wraith",1],["Seer, Wattson, Wraith",1],["Mad Maggie, Wattson, Wraith",1],["Gibraltar, Wattson, Wraith",1],["Fuse, Pathfinder, Sparrow",1],["Gibraltar, Rampart, Wraith",1],["Fuse, Rampart, Wraith",1]],[["SEN Monsoon","Charge Rifle","Nemesis"],["SEN FunFPS","Nemesis","Hemlok"],["SEN Blinkzr","Nemesis","Prowler"]],["Nemesis","Charge Rifle"]],
      ["Shopify Rebellion",[["Catalyst, Fuse, Sparrow",2],["Alter, Crypto, Seer",1],["Alter, Newcastle, Rampart",1],["Newcastle, Rampart, Wraith",1],["Seer, Wattson, Wraith",1],["Mad Maggie, Wattson, Wraith",1],["Gibraltar, Wattson, Wraith",1],["Fuse, Pathfinder, Sparrow",1]],[["SR zap","Prowler","Nemesis"],["SR sauceror","Nemesis","Prowler"],["SR Xynew","Nemesis","Prowler"]],["Nemesis","Prowler"]],
      ["Team Liquid",[["Alter, Crypto, Seer",1],["Alter, Newcastle, Wattson",1],["Newcastle, Pathfinder, Wattson",1],["Pathfinder, Seer, Wattson",1],["Mad Maggie, Pathfinder, Wattson",1],["Gibraltar, Pathfinder, Wattson",1],["Gibraltar, Pathfinder, Rampart",1],["Gibraltar, Rampart, Valkyrie",1],["Bangalore, Catalyst, Sparrow",1]],[["TL Sikezz","Prowler","Nemesis"],["TL PanicApex","Nemesis","Prowler"],["TL Zer0","Nemesis","Prowler"]],["Nemesis","Prowler"]],
      ["Team RRQ",[["Sparrow, Wattson, Wraith",2],["Gibraltar, Rampart, Wraith",2],["Alter, Catalyst, Crypto",1],["Newcastle, Wattson, Wraith",1],["Mad Maggie, Wattson, Wraith",1],["Seer, Wattson, Wraith",1],["Fuse, Rampart, Wraith",1]],[["RRQ Prycyy","Nemesis","Triple Take"],["RRQ EzFlashKIDZ","Nemesis","Triple Take"],["RRQ STRAFINGFLAME","Nemesis","Triple Take"]],["Nemesis","Triple Take"]],
      ["Team Vision",[["Mad Maggie, Pathfinder, Wattson",2],["Alter, Crypto, Seer",1],["Alter, Newcastle, Seer",1],["Newcastle, Pathfinder, Seer",1],["Gibraltar, Pathfinder, Wattson",1],["Fuse, Pathfinder, Sparrow",1],["Gibraltar, Rampart, Valkyrie",1],["Bangalore, Fuse, Vantage",1]],[["VSN carter","Nemesis","Prowler"],["VSN LOTR31","Nemesis","Prowler"],["VSN Zachmazer","Nemesis","Prowler"]],["Nemesis","Prowler"]],
      ["Team WaR",[["Mad Maggie, Pathfinder, Wattson",2],["Gibraltar, Rampart, Wraith",2],["Alter, Catalyst, Crypto",1],["Alter, Seer, Wattson",1],["Mad Maggie, Pathfinder, Seer",1],["Gibraltar, Pathfinder, Wattson",1],["Bangalore, Catalyst, Valkyrie",1]],[["WAR Uxako","Triple Take","Nemesis"],["WAR Albralelie","Nemesis","Prowler"],["WAR Guts","Nemesis","Prowler"]],["Nemesis","Prowler"]],
      ["White Grim Reaper",[["Alter, Crypto, Mad Maggie",1],["Alter, Newcastle, Rampart",1],["Mad Maggie, Pathfinder, Seer",1],["Seer, Wattson, Wraith",1],["Mad Maggie, Pathfinder, Wattson",1],["Pathfinder, Sparrow, Wattson",1],["Gibraltar, Pathfinder, Rampart",1],["Fuse, Gibraltar, Valkyrie",1],["Bangalore, Catalyst, Sparrow",1]],[["WGR Lykq8don","Prowler","Nemesis"],["WGR juxo","Triple Take","Prowler"],["WGR AQBAJAPAN","Prowler","Triple Take"]],["Prowler","Triple Take"]],
      ["Wolves Esports",[["Alter, Crypto, Fuse",1],["Alter, Newcastle, Rampart",1],["Newcastle, Rampart, Wraith",1],["Mad Maggie, Pathfinder, Seer",1],["Mad Maggie, Pathfinder, Wattson",1],["Gibraltar, Wattson, Wraith",1],["Gibraltar, Pathfinder, Rampart",1],["Bangalore, Fuse, Gibraltar",1],["Bangalore, Rampart, Sparrow",1]],[["WOL Floating","Nemesis","G7 Scout"],["WOL CrazyCong","Nemesis","Charge Rifle"],["WOL QQ","Nemesis","Prowler"]],["Nemesis","Charge Rifle"]]
    ];
    // Editorial analysis of ability combinations, separate from observed picks.
    const tactics={
      "Seer, Wattson, Wraith": "Seer checks for a push before Wraith commits a portal. Wattson can fence the destination and protect the squad while it resets.",
      "Bangalore, Catalyst, Sparrow": "Bangalore smokes a crossing and Catalyst cuts off a second sightline. Sparrow’s darts can warn the team when someone follows through the cover.",
      "Alter, Crypto, Seer": "Crypto scouts the other side of a wall, Seer checks for nearby defenders, and Alter opens an unexpected entry once the squad knows where to push.",
      "Alter, Seer, Wattson": "Seer watches for pressure while Wattson secures the room. Alter gives the squad a way out if enemies block the doors.",
      "Mad Maggie, Pathfinder, Wattson": "Pathfinder gets the team onto a roof, Wattson secures the climb routes, and Maggie drills enemies hiding behind cover below.",
      "Gibraltar, Pathfinder, Wattson": "Pathfinder moves the team to high ground. Gibraltar’s dome buys time to land and set up Wattson’s fences.",
      "Fuse, Pathfinder, Sparrow": "Sparrow finds a team behind cover and Fuse forces them out. Pathfinder can then move the squad to an angle that catches the retreat.",
      "Alter, Newcastle, Wattson": "Alter gets the squad inside a building without contesting the main door. Newcastle covers exposed angles while Wattson secures the entrances.",
      "Newcastle, Rampart, Wraith": "Wraith’s portal moves the squad to a new position. Newcastle blocks incoming fire while Rampart builds firing lanes behind her walls.",
      "Gibraltar, Wattson, Wraith": "Wraith links two positions, Gibraltar shelters the exit during the move, and Wattson makes it risky for opponents to chase through.",
      "Mad Maggie, Wattson, Wraith": "Maggie forces a defender off cover. Wraith can portal the team up to the opening or back to Wattson’s protected position.",
      "Gibraltar, Pathfinder, Rampart": "Pathfinder reaches a ledge, Gibraltar covers the landing, and Rampart turns an exposed perch into a shooting position.",
      "Gibraltar, Rampart, Valkyrie": "Valkyrie can bypass a dangerous choke. Gibraltar covers the landing while Rampart builds the longer-term defensive position.",
      "Lifeline, Rampart, Valkyrie": "Valkyrie relocates the squad, Rampart supplies cover after landing, and Lifeline helps recover a teammate without taking another gun out of the fight.",
      "Alter, Crypto, Fuse": "Crypto locates the defenders and can hit their setup with an EMP. Fuse pressures the doorway while Alter opens a different way in.",
      "Newcastle, Pathfinder, Rampart": "Pathfinder can reach high ground that lacks cover. Newcastle protects the first few seconds and Rampart sets up a sustained crossfire.",
      "Pathfinder, Seer, Wattson": "Seer checks whether a destination is occupied before Pathfinder commits the zipline. Wattson can then fence the approach.",
      "Mad Maggie, Pathfinder, Seer": "Seer helps locate a defender tucked behind cover. Maggie drills that spot while Pathfinder creates a second angle.",
      "Newcastle, Rampart, Valkyrie": "Valkyrie can move the team over a contested route. Newcastle and Rampart can build cover in a landing zone with little natural protection.",
      "Mad Maggie, Pathfinder, Sparrow": "Sparrow tags a position, Maggie pushes the defenders off it with her drill, and Pathfinder gives the squad a route to capitalize.",
      "Pathfinder, Sparrow, Wattson": "Sparrow watches the approach while Pathfinder connects two positions. Wattson can fence the zipline landing to discourage a chase.",
      "Bangalore, Fuse, Sparrow": "Sparrow identifies pressure from the flank. Bangalore blocks the long angle while Fuse pressures the team in front.",
      "Alter, Mad Maggie, Seer": "Seer checks which side of a wall is occupied, Maggie pressures that cover, and Alter gives teammates a second entry.",
      "Fuse, Gibraltar, Pathfinder": "Fuse drives opponents off a choke. Pathfinder creates a route past it, with Gibraltar ready to cover teammates as they arrive.",
      "Gibraltar, Rampart, Wraith": "Wraith offers a route out of a bad fight. Gibraltar protects a short reset, and Rampart’s walls give the squad an angle to fire back.",
      "Alter, Catalyst, Crypto": "Crypto checks the building before Alter opens a breach. Catalyst can reinforce doors behind the squad to isolate the fight.",
      "Fuse, Rampart, Wraith": "Rampart holds the long angle while Fuse clears enemies from cover. Wraith can move the squad up without abandoning its escape route.",
      "Alter, Newcastle, Rampart": "Alter opens a route past the front door. Newcastle shields teammates as they enter, and Rampart sets up cover facing the likely counterpush.",
      "Catalyst, Fuse, Wraith": "Fuse pressures one side of a choke. Catalyst blocks vision on the other, and Wraith portals teammates through the safer route.",
      "Alter, Newcastle, Seer": "Seer checks for a nearby threat before Alter opens a flank. Newcastle can cover an exposed exit or help a downed teammate.",
      "Bangalore, Gibraltar, Sparrow": "Sparrow watches the route ahead. Bangalore’s smoke hides the approach and Gibraltar’s dome protects the final stretch if the squad gets caught.",
      "Fuse, Sparrow, Wraith": "Sparrow marks defenders and Fuse pressures their cover. Wraith can open a path to follow up or extract a teammate.",
      "Rampart, Sparrow, Wraith": "Sparrow scouts the next position, Wraith connects it by portal, and Rampart makes the exit easier to hold.",
      "Newcastle, Pathfinder, Seer": "Seer checks high ground for defenders. Pathfinder moves the team up, and Newcastle can protect the squad if the landing is contested.",
      "Alter, Crypto, Sparrow": "Crypto scouts from range while Sparrow’s dart watches a closer approach. Alter can exploit the safer opening without using a doorway.",
      "Alter, Mad Maggie, Wattson": "Wattson holds a fallback room while Maggie drills a neighboring position. Alter can open a short route to attack or return.",
      "Axle, Fuse, Gibraltar": "Fuse pressures a defender out of cover. Axle’s speed gate can close the distance, and Gibraltar can shelter the team if the push stalls.",
      "Axle, Bangalore, Vantage": "Vantage spots a vulnerable target at range. Bangalore blocks the opposing crossfire while Axle helps the squad close the gap.",
      "Catalyst, Crypto, Wraith": "Crypto checks the rotation before anyone commits. Catalyst blocks sightlines while Wraith connects the old position to the new one.",
      "Newcastle, Wattson, Wraith": "Wraith can bring the squad to a defensible room. Newcastle covers the exposed side and Wattson locks down doors.",
      "Catalyst, Fuse, Sparrow": "Sparrow locates a target, Fuse makes the cover uncomfortable, and Catalyst’s wall can isolate that fight from other squads.",
      "Newcastle, Pathfinder, Wattson": "Pathfinder gets the squad across a gap. Newcastle provides immediate protection, then Wattson sets up to defend the landing.",
      "Sparrow, Wattson, Wraith": "Sparrow alerts the team to a flank, Wattson makes a chase costly, and Wraith keeps an exit available if pressure builds.",
      "Bangalore, Fuse, Vantage": "Vantage holds a long angle as Fuse pushes defenders into view. Bangalore can smoke a third party without obscuring that firing lane.",
      "Bangalore, Catalyst, Valkyrie": "Valkyrie gives the team a route over a choke. If a flight is unsafe, Bangalore and Catalyst can screen a ground rotation instead.",
      "Alter, Crypto, Mad Maggie": "Crypto’s drone finds the defensive setup. Maggie drills the strongest cover while Alter opens an entry away from the pressure.",
      "Fuse, Gibraltar, Valkyrie": "Valkyrie offers a way past a blocked route. Fuse can clear the new position and Gibraltar can protect the landing.",
      "Bangalore, Fuse, Gibraltar": "Bangalore cuts off distant shooters, Fuse drives a nearby team off cover, and Gibraltar gives the squad somewhere to reset.",
      "Bangalore, Rampart, Sparrow": "Sparrow’s dart watches for a flank as Rampart holds a firing lane. Bangalore can smoke a separate angle to limit incoming fire."
    };
    function teamView(index) {
      const [team,comps,players,favorites]=teams[index];
      const counts=new Map();
      for (const [trio,n] of comps) for (const hero of trio.split(", ")) counts.set(hero,(counts.get(hero)||0)+n);
      const sorted=[...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]));
      const top=sorted.filter(([,n])=>n>=sorted[2][1]);
      const pickRow=([name,n])=>'<div style="padding:6px 0"><b style="display:flex;justify-content:space-between;gap:6px">'+esc(name)+'<span class="ji-pct">'+n+'/9 · '+(n*100/9).toFixed(1)+'%</span></b><div class="ji-track" style="margin-top:5px"><i style="width:'+n/9*100+'%"></i></div></div>';
      const trioRow=([trio,n])=>'<details'+(n===comps[0][1] && n>1?' open':'')+'><summary style="grid-template-columns:auto minmax(0,1fr) auto"><span class="ji-num">'+n+'/9</span><b>'+esc(trio.replaceAll(", "," / "))+'</b></summary><p class="ji-num">Jarvis analysis</p><p>'+esc(tactics[trio])+'</p></details>';
      return '<p class="ji-tag">'+esc(team)+' · Legend picks</p>'+
        '<p class="ji-foot">Games played out of nine. These legends were not necessarily picked together.</p>'+
        top.map(pickRow).join("")+
        (sorted.length>top.length?'<details><summary><span class="ji-num">#</span><b>All other picks ('+(sorted.length-top.length)+')</b></summary>'+sorted.slice(top.length).map(pickRow).join("")+'</details>':'')+
        '<p class="ji-tag" style="margin-top:16px">Actual trios · Why they work</p>'+
        '<p class="ji-foot">'+(comps.length===9?'Nine games, nine different trios. ':'')+'Tap a trio for tactical analysis. These are possible uses of the abilities, not confirmed team calls.</p>'+
        comps.map(trioRow).join("")+
        '<p class="ji-tag" style="margin-top:16px">Most held by team</p><h3>'+favorites.map(esc).join(' · ')+'</h3>'+
        '<p class="ji-tag" style="margin-top:16px">Player weapons</p>'+
        '<p class="ji-foot">Two most-held guns per player across the finals. They may come from different games. Tap a player for suggested builds.</p>'+
        players.map(([name,x,y],i)=>'<details><summary>'+rank(i)+'<span><b>'+esc(name)+'</b><br>'+esc(x)+' · '+esc(y)+'</span></summary><p class="ji-num">Jarvis suggestions · attachments unverified</p>'+kit(x)+kit(y)+'</details>').join("");
    }
    function kit(name) {
      const [, ,setup,red]=guns.find(g=>g[0]===(name==='Bocek'?'Bocek Bow':name));
      return '<div class="ji-role"><b>'+name+'</b><p>'+setup+'</p><b class="'+(["none","fixed"].includes(red)?"ji-num":"ji-red")+'">'+reds[red][0]+'</b><p>'+reds[red][1]+'</p></div>';
    }
    const head=(num,title)=>'<div class="ji-tag">ALGS / '+num+'</div><h3>'+title+'</h3>';
    const rank=i=>'<span class="ji-num">'+String(i+1).padStart(2,"0")+'</span>';
    panel.innerHTML=`<div class="ji">
    <section class="meta-card">${head("01","Pro teams")}
    <p>Year 6 · Split 2 Playoffs · Finals · 9 games</p>
    <label for="pro-team" class="ji-num">Choose a team · 20 finalists</label>
    <select id="pro-team" style="display:block;box-sizing:border-box;width:100%;font:600 18px Rajdhani,sans-serif;color:var(--accent);background:var(--panel);min-height:48px;border:1px solid var(--accent);border-radius:10px;padding:8px;margin:6px 0 16px">
    ${teams.map(([team],i)=>'<option value="'+i+'">'+esc(team)+'</option>').join("")}</select>
    <div id="pro-team-view" aria-live="polite">${teamView(0)}</div>
    <p class="ji-foot"><a href="https://apexlegendsstatus.com/algs/Y6-Split2/ALGS-Playoffs/Global/Finals/Finals" rel="noopener noreferrer" target="_blank">Apex Legends Status · Finals report ↗</a></p></section>
    <section class="meta-card">${head("02","Legend picks")}
    <p>Share of 180 team lineups · tied tenth included</p>
    <div class="ji-chart">${legends.map(([name,n],i)=>'<div class="ji-row">'+rank(Math.min(i,9))+'<b>'+name+'</b><div class="ji-track"><i style="width:'+100*n/70+'%"></i></div><span class="ji-pct">'+(100*n/180).toFixed(1)+'%</span></div>').join("")}</div>
    <h3>Most played trios</h3>
    <p>13 picks · Gibraltar / Rampart / Wraith</p><p>12 picks · Seer / Wattson / Wraith</p><p>12 picks · Mad Maggie / Pathfinder / Wattson</p></section>
    <section class="meta-card">${head("03","Most used guns")}
    <p>Players who held each gun for at least one minute across the finals. Expand to see its share of total gun time and a suggested build.</p>
    ${usage.sort((a,b)=>b[1]-a[1]||b[2]-a[2]).map(([name,n,p],i)=>'<details><summary>'+rank(i)+'<b><small>'+n+' players</small>'+name+'</b></summary><p>'+p.toFixed(1)+'% of gun time · Jarvis setup suggestion</p>'+kit(name)+'</details>').join("")}</section>
    <section class="meta-card">${head("04","Red attachments")}
    <p>Package contents across 36 drops. The report does not identify who equipped them.</p>
    ${[["mag",4],["laser",3],["stock",1]].map(([key,n])=>'<div class="ji-role"><b class="ji-red">'+reds[key][0]+' · '+n+'/36</b><p>'+reds[key][1]+'</p></div>').join("")}</section></div>`;
    const picker=panel.querySelector("#pro-team");
    picker.onchange=()=>{ panel.querySelector("#pro-team-view").innerHTML=teamView(Number(picker.value)); };

  }


  function renderIntel(box) {
    const picks = [
      ["Pathfinder",16.7,15.6,17.7,16.7],["Loba",15.9,15.5,16.1,16.2],
      ["Revenant",11.2,10.6,11.9,11.2],["Octane",10.8,10.5,11.1,10.9],
      ["Mad Maggie",5.2,5.8,4.6,5],["Bangalore",3.7,3.5,3.7,3.8],
      ["Alter",3.4,5,2.4,2.9],["Gibraltar",3.4,3.2,3.5,3.4],
      ["Conduit",2.9,3,2.7,2.9],["Wraith",2.8,2.8,2.6,3]
    ];
    const maps = [
      ["E-District","Take the rooftops",[[0,"Zip the squad above street level before the push."],[6,"Breach a defended floor through a wall or ceiling."],[4,"Drill enemies out of doorways and tight cover."]]],
      ["Storm Point","Cross open ground",[[0,"Set a zipline to high ground before the ring moves."],[5,"Smoke the enemy sightline while the squad crosses."],[1,"Restock shields and ammo without leaving cover."]]],
      ["World’s Edge","Own the choke",[[0,"Secure a roof overlooking the next rotation."],[4,"Force teams off rocks and out of narrow entrances."],[7,"Dome the squad for a reset between buildings."]]]
    ];
    const reds = {
      mag:["Overflowing Magazine","Extra rounds, slower reload. Finish the push before you reload."],
      laser:["Tactical Laser","Faster reloads and tight hipfire. Expect more recoil when aiming."],
      stock:["Agile Standard Stock","Faster strafing costs magazine capacity."],
      barrel:["Headseeker Barrel","More headshot damage at the cost of hipfire accuracy."],
      rapid:["Rapid Sniper Stock","Faster follow-up shots, fewer rounds per magazine."],
      none:["Keep standard gear","No red upgrade recommended for this setup."],
      fixed:["Keep the supplied kit","Use the package configuration."]
    };
    const guns = apexArmory();
    const tag = (n,label) => '<div class="ji-tag">'+n+' / '+label+'</div>';
    const link = (url,label) => '<a target="_blank" rel="noopener noreferrer" href="'+url+'">'+label+' ↗</a>';
    const pad = n => String(n).padStart(2,"0");
    const root = document.createElement("div");
    root.className = "ji";
    box.appendChild(root);
    root.innerHTML = `<style>
     #meta-box .ji,#apex-pane-pros .ji{display:grid;gap:14px;min-width:0;grid-template-columns:minmax(0,1fr);--jet:var(--accent);font-size:15px;line-height:1.4}
    .ji .meta-card{min-width:0;overflow:hidden;background-image:linear-gradient(125deg,rgba(var(--c),.09),transparent 55%)}
    .ji .ji-tag,.ji .ji-num,.ji .ji-pct,.ji .ji-red{font:500 11px/1.5 "IBM Plex Mono",monospace;color:var(--jet);letter-spacing:.08em;text-transform:uppercase}
    .ji .ji-tag{display:flex;align-items:center;gap:10px}
    .ji .ji-tag:after{content:"";height:1px;background:var(--line);flex:1}
    .ji h3{font:700 24px/1.12 Rajdhani,sans-serif;margin:7px 0}
    .ji p{font-size:14px;margin:6px 0;line-height:1.45}
    .ji a,.ji .ji-pct{color:var(--jet)}
    .ji .ji-foot{font-size:12px;opacity:.85;margin-top:12px}
    .ji .ji-row,.ji summary{display:grid;grid-template-columns:23px 1fr auto;gap:9px;align-items:center;min-height:44px}
    .ji .ji-row{grid-template-columns:21px minmax(90px,auto) 1fr 51px;gap:6px;min-height:36px;font-size:14px}
    .ji .ji-chart{display:grid;grid-template-columns:auto max-content 1fr auto;align-items:center;gap:0 8px}
    .ji .ji-chart .ji-row{display:contents}
    .ji .ji-row b{padding:8px 0}
    .ji .ji-pct{text-align:right;font-size:12px}
    .ji .ji-track{height:5px;border-radius:8px;background:var(--line);overflow:hidden}
    .ji .ji-track i{height:100%;display:block;background:linear-gradient(90deg,rgba(var(--c),.42),var(--jet));border-radius:8px}
    .ji button,.ji input{font:inherit;color:inherit;background:rgba(var(--c),.04);border:1px solid var(--line);border-radius:10px;padding:9px;min-height:44px}
    .ji button{cursor:pointer;font-size:13px;font-weight:600;flex:1 1 74px;padding:6px}
    .ji button[aria-pressed=true]{color:var(--jet);border-color:currentColor;background:rgba(var(--c),.12)}
    .ji .ji-tabs{display:flex;flex-wrap:wrap;gap:5px;margin:12px 0}
    .ji input{box-sizing:border-box;width:100%;font-size:16px;margin:8px 0}
    .ji summary{cursor:pointer;list-style:none}
    .ji summary::-webkit-details-marker{display:none}
    .ji summary:after{content:"+";font-size:20px;color:var(--jet)}
    .ji details[open] summary:after{content:"−"}
    .ji details,.ji .ji-role{border-top:1px solid var(--line);padding:4px 0}
    .ji .ji-role{padding:10px 0 4px}
    .ji summary small,.ji .ji-role small{float:right;font-size:12px;font-weight:400;opacity:.8}
    .ji .ji-red{color:#ff776e;display:block;margin:9px 0 3px}
    .ji .ji-load{padding:0 0 10px 32px}
    .ji details[hidden]{display:none}
    </style>
    <section class="meta-card">${tag("01","Ranked  ·  S31 / Split 2")}<h3>Top 10 legends</h3>
    <p>All ranks · 1,189,359 ranked games</p>
    <div class="ji-chart">${picks.map(([name,p],i)=>'<div class="ji-row"><span class="ji-num">'+pad(i+1)+'</span><b>'+name+'</b><div class="ji-track"><i style="width:'+p/picks[0][1]*100+'%"></i></div><span class="ji-pct">'+p.toFixed(1)+'%</span></div>').join("")}</div>
    <p class="ji-foot">Pick rates · 1 Jan 2027 · ${link("https://apexlegendsstatus.com/meta","Apex Legends Status")}</p></section>
    <section class="meta-card">${tag("02","Map strategy")}<h3>Ranked squads</h3>
    <div class="ji-tabs">${maps.map(([name])=>'<button type="button">'+name+'</button>').join("")}</div>
    <div class="ji-plan" aria-live="polite"></div>
    <p class="ji-foot">Suggested trios · Percentages show map pick rates, not win rates.</p></section>
    <section class="meta-card">${tag("03","Armory  ·  29 weapons")}<h3>Weapon setups</h3>
    <p>Ordered by weapon trackers shown on ranked PC banners, not in-match picks.</p>
    <p class="ji-foot">31,347 players · 30 Dec 2026 · ${link("https://apexkd.com/en/weapons","ApexKD")}</p>
    <input type="search" aria-label="Find a weapon or class" placeholder="Find a gun or class, e.g. Prowler" autocomplete="off">
    <div class="ji-results" role="status"></div>
    ${guns.map(([name,type,kit,key],i)=>'<details><summary><span class="ji-num">'+pad(i+1)+'</span><b><small>'+type+'</small>'+name+'</b></summary><div class="ji-load"><p>'+kit+'</p><b class="'+(key==="none"||key==="fixed"?"ji-num":"ji-red")+'">'+(key==="none"||key==="fixed"?"":"Red pick · ")+reds[key][0]+'</b><p>'+reds[key][1]+'</p>'+(name==="Prowler"?'<p>Use the heavy version for extra bursts indoors. For faster resets, swap to Tactical Laser and a standard heavy mag.</p>':"")+'</div></details>').join("")}
    <p class="ji-foot">One corrupted attachment per gun. Use the regular kit if a slot is locked. ${link("https://www.ea.com/games/apex-legends/apex-legends/news/marked-patch-notes","Attachment rules")} · ${link("https://www.ea.com/games/apex-legends/apex-legends/news/cipher-patch-notes","Cipher changes")}</p></section>`;
    const norm = value => String(value || "").toLowerCase().replace(/[^a-z0-9]/g,"");
    const buttons = [...root.querySelectorAll("button")];
    function choose(i) {
      const [,title,roles] = maps[i];
      buttons.forEach((b,j)=>b.setAttribute("aria-pressed",String(i===j)));
      root.querySelector(".ji-plan").innerHTML = '<p class="ji-num">'+title+'</p>'+roles.map(([id,why])=>'<div class="ji-role"><b><small>'+picks[id][i+2].toFixed(1)+'% picked</small>'+picks[id][0]+'</b><p>'+why+'</p></div>').join("");
    }
    buttons.forEach((b,i)=>b.onclick=()=>choose(i));
    root.syncMap = () => {
      const live = norm(apexData?.ranked?.current?.map);
      const i = maps.findIndex(([name])=>norm(name)===live);
      if (i>=0 || !root.querySelector(".ji-plan").innerHTML) choose(Math.max(0,i));
    };
    root.syncMap();
    mountPros(box,guns,reds);
    const search = root.querySelector("input"), cards = [...root.querySelectorAll("details")];
    search.oninput = () => {
      const q = norm(search.value);
      cards.forEach((card,i)=>card.hidden = !norm(guns[i][0]).includes(q) && !norm(guns[i][1]).includes(q));
      const matches = cards.filter(c=>!c.hidden);
      if (matches.length===1) matches[0].open=true;
      root.querySelector(".ji-results").textContent = matches.length ? "" : "No match. Try SMG, AR or a shorter name.";
    };
  }
  function renderMeta() {
    const box = $("meta-box");
    if (!box) return;
    box.innerHTML = "";
    renderIntel(box);
    const meta = window.APEX_META;
    if (!meta?.proComps?.length) return;
    const card = (title, note) => {
      const c = document.createElement("div");
      c.className = "meta-card";
      c.innerHTML = '<div class="meta-head"><span class="meta-title"></span><span class="meta-note"></span></div>';
      c.querySelector(".meta-title").textContent = title;
      c.querySelector(".meta-note").textContent = note || "";
      box.appendChild(c);
      return c;
    };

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

  }

  // ---------- Today: weather (Open-Meteo), alerts (weather.gov), news (The Verge) ----------
  const WX = {
    0: ["☀️", "Clear"], 1: ["🌤️", "Mostly clear"], 2: ["⛅", "Partly cloudy"], 3: ["☁️", "Cloudy"],
    45: ["🌫️", "Fog"], 48: ["🌫️", "Freezing fog"], 51: ["🌦️", "Light drizzle"], 53: ["🌦️", "Drizzle"], 55: ["🌧️", "Heavy drizzle"],
    56: ["🌧️", "Freezing drizzle"], 57: ["🌧️", "Freezing drizzle"], 61: ["🌦️", "Light rain"], 63: ["🌧️", "Rain"], 65: ["🌧️", "Heavy rain"],
    66: ["🌧️", "Freezing rain"], 67: ["🌧️", "Freezing rain"], 71: ["🌨️", "Light snow"], 73: ["🌨️", "Snow"], 75: ["❄️", "Heavy snow"],
    77: ["🌨️", "Snow grains"], 80: ["🌦️", "Showers"], 81: ["🌧️", "Showers"], 82: ["⛈️", "Heavy showers"], 85: ["🌨️", "Snow showers"],
    86: ["❄️", "Snow showers"], 95: ["⛈️", "Thunderstorms"], 96: ["⛈️", "Thunderstorms + hail"], 99: ["⛈️", "Severe storms"],
  };
  const wx = (code) => WX[code] || ["🌡️", "—"];
  const WINDY_GUST = 30, WINDY_SUSTAINED = 20; // mph

  let wxData = null, wxAlerts = [], wxLoadedAt = 0;
  function getLoc() { try { return JSON.parse(localStorage.getItem("wx_loc") || "null"); } catch (_) { return null; } }

  function showLocForm(msg) {
    const box = $("loc-box");
    box.innerHTML =
      '<form class="form-col" id="loc-form">' +
        '<label>Where are you? (city or ZIP code, saved only on this phone)</label>' +
        '<input id="loc-input" type="text" autocomplete="off" placeholder="e.g. Chicago or 60601">' +
        '<button class="btn-red" style="background:var(--accent);color:#03141b" type="submit">Save location</button>' +
        '<p class="meta-empty" id="loc-msg"></p>' +
      '</form>';
    $("loc-msg").textContent = msg || "";
    $("loc-form").onsubmit = async (e) => {
      e.preventDefault();
      const q = $("loc-input").value.trim();
      if (!q) return;
      $("loc-msg").textContent = "Looking it up…";
      try {
        const us = /^\d{5}$/.test(q) ? "&countryCode=US" : "";
        const r = await fetch("https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json" + us + "&name=" + encodeURIComponent(q));
        const d = await r.json();
        const p = d.results && d.results[0];
        if (!p) { $("loc-msg").textContent = "Couldn't find that place. Try a nearby city name."; return; }
        localStorage.setItem("wx_loc", JSON.stringify({ name: p.name + (p.admin1 ? ", " + p.admin1 : ""), lat: p.latitude, lon: p.longitude, country: p.country_code }));
        box.innerHTML = "";
        loadWeather(true);
      } catch (_) { $("loc-msg").textContent = "Couldn't reach the weather service. Try again."; }
    };
  }

  async function loadWeather(force = false) {
    const loc = DEMO ? { name: "Your city", lat: 0, lon: 0, country: "US" } : getLoc();
    if (!loc) { showLocForm(); $("weather-card").hidden = true; renderAlerts(); buildBriefing(); return; }
    if (!force && wxData && Date.now() - wxLoadedAt < 10 * 60 * 1000) { renderWeather(loc); return; }
    try {
      if (DEMO) {
        const now = new Date(); now.setMinutes(0, 0, 0);
        const times = [], temps = [], codes = [], rain = [];
        for (let h = 0; h < 24; h++) { const t = new Date(now.getTime() + h * 3600e3); times.push(t.toISOString().slice(0, 16)); temps.push(41 - Math.round(Math.abs(h - 4) * 0.8)); codes.push(h < 3 ? 3 : h < 7 ? 61 : 2); rain.push(h < 3 ? 20 : h < 7 ? 70 : 10); }
        wxData = { current: { temperature_2m: 41, apparent_temperature: 33, weather_code: 3, wind_speed_10m: 22, wind_gusts_10m: 38 },
          hourly: { time: times, temperature_2m: temps, weather_code: codes, precipitation_probability: rain },
          daily: { temperature_2m_max: [46, 44], temperature_2m_min: [34, 31], precipitation_probability_max: [70, 60], wind_gusts_10m_max: [41, 20] } };
        wxAlerts = [{ event: "Wind Advisory", headline: "Wind Advisory until 7 PM. Gusts up to 45 mph expected.", severity: "Moderate" }];
      } else {
        const url = "https://api.open-meteo.com/v1/forecast?latitude=" + loc.lat + "&longitude=" + loc.lon +
          "&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m" +
          "&hourly=temperature_2m,weather_code,precipitation_probability" +
          "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_gusts_10m_max" +
          "&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=2";
        wxData = await (await fetch(url)).json();
        wxAlerts = [];
        if (loc.country === "US") {
          try {
            const a = await (await fetch("https://api.weather.gov/alerts/active?point=" + (+loc.lat).toFixed(4) + "," + (+loc.lon).toFixed(4))).json();
            wxAlerts = (a.features || []).map((f) => f.properties || {}).filter((p) => p.event);
          } catch (_) { /* alerts are a bonus; skip if unreachable */ }
        }
      }
      wxLoadedAt = Date.now();
      setRainLevel();
      renderWeather(loc);
    } catch (_) {
      $("weather-card").hidden = true;
      $("alerts-box").innerHTML = '<div class="alert"><p class="alert-title">Couldn\'t load the weather</p><p class="alert-sub">Check your internet and tap ↻.</p></div>';
    }
    buildBriefing();
  }

  function isWindy() {
    const c = wxData && wxData.current;
    return !!c && (c.wind_gusts_10m >= WINDY_GUST || c.wind_speed_10m >= WINDY_SUSTAINED);
  }

  function renderWeather(loc) {
    if (!wxData || !wxData.current) return;
    const c = wxData.current, d = wxData.daily || {};
    const [icon, cond] = wx(c.weather_code);
    $("weather-card").hidden = false;
    $("wx-place").textContent = "📍 " + loc.name;
    $("wx-temp").textContent = Math.round(c.temperature_2m);
    $("wx-cond").textContent = cond + " · feels like " + Math.round(c.apparent_temperature) + "°";
    $("wx-icon").textContent = icon;
    $("wx-hilo").textContent = Math.round(d.temperature_2m_max[0]) + "° / " + Math.round(d.temperature_2m_min[0]) + "°";
    $("wx-rain").textContent = (d.precipitation_probability_max ? d.precipitation_probability_max[0] : 0) + "%";
    const windEl = $("wx-wind");
    windEl.textContent = Math.round(c.wind_speed_10m) + " mph";
    windEl.parentElement.classList.toggle("windy", isWindy());
    windEl.previousElementSibling.textContent = isWindy() ? "💨 Windy" : "Wind";
    // next 12 hours
    const h = wxData.hourly || {}, hours = $("wx-hours");
    hours.innerHTML = "";
    const nowKey = Date.now() - 3600e3;
    let shown = 0;
    for (let k = 0; k < (h.time || []).length && shown < 12; k++) {
      const t = new Date(h.time[k]);
      if (t.getTime() < nowKey) continue;
      const div = document.createElement("div");
      div.className = "wx-hour";
      div.innerHTML = "<b></b><span></span>";
      div.firstChild.textContent = shown === 0 ? "Now" : t.toLocaleTimeString([], { hour: "numeric" }).replace(" ", "").toLowerCase();
      div.children[1].textContent = wx(h.weather_code[k])[0];
      div.appendChild(document.createTextNode(Math.round(h.temperature_2m[k]) + "°"));
      hours.appendChild(div);
      shown++;
    }
    renderAlerts();
  }

  function renderAlerts() {
    buildBriefing();
    const box = $("alerts-box");
    box.innerHTML = "";
    const add = (cls, title, sub) => {
      const el = document.createElement("div");
      el.className = "alert " + cls;
      el.innerHTML = '<p class="alert-title"></p><p class="alert-sub"></p>';
      el.firstChild.textContent = title; el.lastChild.textContent = sub || "";
      box.appendChild(el);
    };
    for (const a of wxAlerts.slice(0, 4)) add("", "⚠️ " + a.event, a.headline || "");
    if (isWindy()) {
      const c = wxData.current;
      add("windy", "💨 It's windy", "Wind " + Math.round(c.wind_speed_10m) + " mph, gusts up to " + Math.round(c.wind_gusts_10m) + " mph.");
    }
    if (wxData && !wxAlerts.length && !isWindy()) add("ok", "✅ No weather alerts", "Nothing to worry about right now.");
  }

  // News: one feed for AI (split into Safety & Rules vs Progress), one for gaming.
  const FEEDS = { ai: "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml", gaming: "https://www.theverge.com/rss/games/index.xml" };
  const SAFETY_RE = /safety|safe\b|regulat|law|lawsuit|sue[sd]?\b|court|ban|rule|policy|congress|senate|bill\b|govern|ftc|eu\b|risk|harm|privacy|copyright|deepfake|ethic|security|attorney/i;
  let news = { safety: [], progress: [], gaming: [] }, newsAt = 0;

  function pickImg(it) {
    if (it.thumbnail) return it.thumbnail;
    if (it.enclosure && it.enclosure.link) return it.enclosure.link;
    const m = /<img[^>]+src="([^"]+)"/.exec(it.content || it.description || "");
    return m ? m[1].replace(/&amp;/g, "&") : "";
  }
  const pubTime = (it) => new Date(String(it.pubDate || "").replace(" ", "T") + "Z").getTime() || 0;
  function ago(ms) {
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 60) return Math.max(1, m) + "m ago";
    const h = Math.round(m / 60);
    return h < 24 ? h + "h ago" : Math.round(h / 24) + "d ago";
  }

  async function fetchFeed(url) {
    const r = await fetch("https://api.rss2json.com/v1/api.json?rss_url=" + encodeURIComponent(url));
    const d = await r.json();
    if (d.status !== "ok") throw new Error(d.message || "feed error");
    return (d.items || []).map((it) => ({ title: it.title, link: it.link, img: pickImg(it), at: pubTime(it), cats: (it.categories || []).join(" "), desc: it.description || "" }));
  }

  async function loadTodayNews(force = false) {
    if (!force && newsAt && Date.now() - newsAt < 30 * 60 * 1000) { renderTodayNews(); return; }
    const cached = JSON.parse(localStorage.getItem("news_cache") || "null");
    if (!force && cached && Date.now() - cached.at < 30 * 60 * 1000) { news = cached.news; newsAt = cached.at; renderTodayNews(); return; }
    try {
      if (DEMO) {
        const t = Date.now();
        news = {
          safety: [{ title: "States sue AI companies to halt 'ultrahazardous' AI development", link: "#", img: "", at: t - 5 * 3600e3 }, { title: "Report: AI agents are getting better at hiding side tasks from monitors", link: "#", img: "", at: t - 20 * 3600e3 }],
          progress: [{ title: "OpenAI says AI agents need to get simpler", link: "#", img: "", at: t - 3 * 3600e3 }, { title: "Gemini's computer use is now free on Mac", link: "#", img: "", at: t - 9 * 3600e3 }],
          gaming: [{ title: "Apex Legends Season 31 mid-season update detailed", link: "#", img: "", at: t - 2 * 3600e3 }, { title: "The biggest game releases coming in January", link: "#", img: "", at: t - 7 * 3600e3 }],
        };
      } else {
        const [ai, games] = await Promise.all([fetchFeed(FEEDS.ai).catch(() => []), fetchFeed(FEEDS.gaming).catch(() => [])]);
        news = { safety: [], progress: [], gaming: games };
        for (const it of ai) (SAFETY_RE.test(it.title + " " + it.cats) ? news.safety : news.progress).push(it);
        if (!ai.length && !games.length) throw new Error("no news");
        localStorage.setItem("news_cache", JSON.stringify({ at: Date.now(), news }));
      }
      newsAt = Date.now();
    } catch (_) { /* keep whatever we had */ }
    renderTodayNews();
    buildBriefing();
  }

  // ---------- AI news tab ----------
  // Feeds and sorting words live in ainews.js. Every story lands in exactly one topic.
  // Saved copy: { at: when the headlines were collected, asked: when we last checked, items, ok, late: [names] } in localStorage "ainews_cache" (never in a backup file).
  const AI_TOPICS = [["safety", "Safety", "amber"], ["models", "New models", "blue"], ["rules", "Regulation", "violet"], ["progress", "Progress", "green"]];
  // An extra button that cuts across the topics: every story about Anthropic or Claude, whoever wrote it.
  const AI_FOCUS = ["anthropic", "Anthropic", "coral"];
  const AI_FRESH = 15 * 60 * 1000, AI_LATE = 6 * 3600e3, AI_KEEP = 21 * 86400e3;
  let aiTopic = "all", aiNews = null, aiLoading = null, aiSince = 0, aiRun = 0, aiRetrying = false;

  const aiTopicFromWords = (t) => /\b(anthropic|claude)\b/.test(t) ? "anthropic" : /regulat|\brules?\b|\blaws?\b|policy/.test(t) ? "rules" : /safety/.test(t) ? "safety" : /\bmodels?\b/.test(t) ? "models" : /\bprogress\b/.test(t) ? "progress" : "all";
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);

  // New stories first, then the saved ones, so a source that is down keeps its last headlines.
  function mergeAi(fresh, saved) {
    const seen = new Set(), now = Date.now();
    return fresh.concat(saved).filter((it) => {
      const k = normalize(it.title);
      if (!k || seen.has(k) || !(it.at > now - AI_KEEP)) return false;
      seen.add(k); return true;
    }).sort((a, b) => b.at - a.at).filter((it, i) => i < 150 || it.an).slice(0, 250); // when trimming, Anthropic stories go last
  }

  // The ready-made file: a job in Jarvis's own GitHub collects every feed once an hour (tools/fetch-ainews.mjs),
  // so the phone makes one request, to GitHub only. Shared by every news tab, so it is asked for at most once a minute.
  let aiFileAsk = null, aiFileAt = 0;
  function aiFile(force = false) {
    if (aiFileAsk && !force && Date.now() - aiFileAt < 60000) return aiFileAsk;
    aiFileAt = Date.now();
    return (aiFileAsk = (async () => {
      try {
        const r = await withTimeout(fetch(window.AI_NEWS.ready, { cache: "no-cache", credentials: "omit", referrerPolicy: "no-referrer" }), 8000);
        const d = r.ok ? await withTimeout(r.json(), 8000) : null;
        if (d && d.feeds && typeof d.feeds === "object" && d.at > 0) return { at: Math.min(d.at, Date.now()), feeds: d.feeds, got: d.got || {} };
      } catch (_) { /* handled below */ }
      aiFileAt = 0; // failed: the next look asks again
      return { at: 0, feeds: {}, got: {} };
    })());
  }
  // Just the stories: { feed address: [story] }, or {} when the file can't be reached.
  const aiReady = async (force) => (await aiFile(force)).feeds;

  // Resolves after the first pass. The free feed service sometimes turns away a few feeds
  // ("too many new feeds"), so those are asked again quietly, waiting longer each time (8, 20, 45, 90 seconds).
  function loadAiNews(force = false) {
    if (!aiNews) {
      const c = loadJ("ainews_cache", null);
      if (c && Array.isArray(c.items)) aiNews = { at: Number(c.at) || 0, asked: Number(c.asked) || 0, ok: Number(c.ok) || 0, late: Array.isArray(c.late) ? c.late.map(String) : [],
        items: mergeAi(c.items.filter((x) => x && typeof x.title === "string" && window.AI_NEWS.okLink(x.src, x.link)), []) };
    }
    if (aiLoading) return aiLoading;
    const A = window.AI_NEWS, total = A.feeds.length;
    if (!force && aiNews && aiNews.ok && Date.now() - aiNews.asked < (aiNews.ok < total ? 3 * 60 * 1000 : AI_FRESH)) return Promise.resolve();
    const run = ++aiRun;
    aiRetrying = false;
    aiLoading = (async () => {
      if (DEMO) { aiNews = { at: Date.now(), asked: Date.now(), ok: total, late: [], items: mergeAi(A.sample(), []) }; return; }
      const left = await aiPass(A.feeds, 0, await aiFile(force));
      if (left.length && left.length < total) { aiRetrying = true; aiRetry(run, left, total - left.length); }
    })().finally(() => { aiLoading = null; });
    return aiLoading;
  }

  // One story from outside, checked and tidied, or null. A single bad story never spoils the rest of its feed.
  function aiStory(f, it) {
    const A = window.AI_NEWS;
    try {
      const at = Number(it.at), title = plainText(it.title).slice(0, 240);
      if (!title || !(at > 0) || at > Date.now() + 86400e3) return null; // no title, no date, or dated in the future
      const clean = { title, link: String(it.link), cats: String(it.cats || ""), desc: String(it.desc || "") };
      const topic = A.sort(f, clean);
      return topic ? { title, link: clean.link, at: Math.min(at, Date.now()), src: f.name, co: !!f.company, an: A.aboutAnthropic(f, clean), topic } : null;
    } catch (_) { return null; }
  }

  // Takes stories from the ready-made file, and asks the feed service (two at a time) for feeds the file doesn't
  // have, or for all of them if the hourly job has gone quiet. Saves the result and returns the feeds still missing.
  async function aiPass(feeds, okBefore, file = null) {
    const A = window.AI_NEWS, quiet = !!file && Date.now() - file.at > AI_LATE, got = [], left = [], late = new Set();
    const take = (f, list) => { for (const it of list) { const x = aiStory(f, it); if (x) got.push(x); } };
    const queue = feeds.filter((f) => {
      const list = file && file.feeds[f.url];
      if (!Array.isArray(list)) return true; // an empty list is fine: that source just hasn't posted in 3 weeks
      take(f, list);
      if (Date.now() - (Number(file.got[f.url]) || file.at) > 86400e3) late.add(f.name);
      return quiet;
    });
    const asked = queue.length;
    await Promise.all([1, 2].map(async () => {
      for (let f; (f = queue.shift());) {
        try { take(f, await withTimeout(fetchFeed(f.url), 12000)); late.delete(f.name); }
        catch (_) { left.push(f); /* its saved stories stay */ }
      }
    }));
    const old = aiNews || { at: 0, items: [], late: [] }, ok = okBefore + feeds.length - left.length, direct = asked > left.length;
    aiNews = {
      // The true age of the headlines: when they were collected, not when the phone looked.
      at: quiet && direct ? Date.now() : Math.max(file ? file.at : 0, old.at) || (direct ? Date.now() : 0),
      asked: Date.now(), ok, late: file ? [...late] : old.late || [], items: mergeAi(got, old.items),
    };
    if (ok) { try { saveJ("ainews_cache", aiNews); } catch (_) { /* storage full: still works, just not saved */ } }
    return left;
  }
  async function aiRetry(run, left, ok) {
    for (const wait of [8000, 20000, 45000, 90000]) {
      await new Promise((r) => setTimeout(r, wait));
      if (run !== aiRun) return; // a newer refresh took over
      const still = await aiPass(left, ok);
      ok += left.length - still.length; left = still;
      if (run !== aiRun) return;
      if (!left.length) break;
      if (currentTab === "ai") renderAiNews();
    }
    aiRetrying = false;
    if (currentTab === "ai") renderAiNews();
  }
  const plainText = (h) => new DOMParser().parseFromString(String(h || ""), "text/html").body.textContent.replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim(); // no invisible or text-flipping characters

  async function openAiTab(force = false) {
    if (!force) {
      aiSince = Number(localStorage.getItem("ainews_seen")) || Date.now() - 86400e3;
      localStorage.setItem("ainews_seen", String(Date.now()));
    }
    const p = loadAiNews(force);
    renderAiNews();
    await p;
    renderAiNews();
  }

  const aiItems = (topic) => (aiNews ? aiNews.items : []).filter((it) => topic === "all" || (topic === "anthropic" ? it.an : it.topic === topic));
  function aiRow(it) {
    const isNew = it.at > aiSince;
    // No pictures: loading them would tell each site you were here before you tapped anything.
    // noreferrer: the site you open isn't told you came from Jarvis.
    return '<a class="news-item ai-item" target="_blank" rel="noopener noreferrer" href="' + esc(window.AI_NEWS.okLink(it.src, it.link) ? it.link : "#") + '">' +
      '<span class="ai-body"><span class="news-t">' + esc(it.title) + '</span><span class="news-when">' + (isNew ? '<b class="ai-new">NEW</b>' : "") +
      esc(it.src) + (it.co ? ' <span class="ai-co">COMPANY</span>' : "") + " · " + ago(it.at) + "</span></span></a>";
  }

  function renderAiNews() {
    const total = window.AI_NEWS.feeds.length, busy = !!aiLoading;
    $("ai-refresh").disabled = busy;
    const age = aiNews && aiNews.at ? Date.now() - aiNews.at : 0, late = (aiNews && aiNews.late) || [];
    $("ai-status").textContent = busy ? "Checking the news…"
      : !aiNews || !aiNews.at ? "Couldn't reach the news. Tap ↻ to try again."
      : !aiNews.ok ? "Couldn't refresh. Showing headlines from " + ago(aiNews.at) + "."
      : "Collected " + ago(aiNews.at) + (aiNews.ok < total ? " · " + aiNews.ok + " of " + total + " news feeds" + (aiRetrying ? ", asking the rest again…" : " answered")
        : late.length ? " · waiting on " + late.join(", ") : " · all " + total + " news feeds");
    $("ai-status").classList.toggle("old", !busy && age > 3 * 3600e3);
    $("ai-filter").innerHTML = [["all", "All", ""], AI_FOCUS].concat(AI_TOPICS).map(([id, label, dot]) =>
      '<button type="button" class="ai-chip' + (id === aiTopic ? " on" : "") + '" data-topic="' + id + '" aria-pressed="' + (id === aiTopic) + '">' + (dot ? '<span class="tagdot ' + dot + '"></span>' : "") + label + "</button>").join("");
    // Anthropic comes first. What it already shows isn't repeated in the topics below it.
    const all = aiTopic === "all", groups = [AI_FOCUS].concat(AI_TOPICS).filter(([id]) => all || id === aiTopic);
    const shown = new Set();
    $("ai-list").innerHTML = groups.map(([id, label, dot]) => {
      const items = aiItems(id), show = all ? items.filter((it) => !shown.has(it)).slice(0, id === AI_FOCUS[0] ? 5 : 3) : items.slice(0, 40);
      show.forEach((it) => shown.add(it));
      return '<div class="news-sec" data-sec="' + id + '"><p class="news-sec-h"><span class="tagdot ' + dot + '"></span>' + label + "</p>" +
        '<div class="news-list">' + (show.length ? show.map(aiRow).join("") : '<p class="news-empty">' + (busy ? "Loading…" : aiNews && aiNews.at ? "Nothing in the last 3 weeks." : "No headlines yet.") + "</p>") + "</div>" +
        (all && items.length > show.length ? '<button type="button" class="news-more" data-topic="' + id + '">See all ' + items.length + " ›</button>" : "") + "</div>";
    }).join("");
    $("ai-sources").textContent = "Headlines from " + [...new Set(window.AI_NEWS.feeds.map((f) => f.name))].join(", ") + ".";
  }

  function sayAiNews(topic) {
    const all = topic === "all", said = new Set(), topics = [AI_FOCUS].concat(AI_TOPICS).filter(([id]) => all || id === topic);
    const parts = topics.map(([id, label]) => {
      const it = aiItems(id).filter((x) => !said.has(x)).slice(0, all ? (id === AI_FOCUS[0] ? 2 : 1) : 3);
      it.forEach((x) => said.add(x));
      return it.length ? label + ": " + it.map((x) => x.title.replace(/[.\s]+$/, "") + ", from " + x.src).join(". ") + "." : "";
    }).filter(Boolean);
    say(parts.length ? parts.join(" ") : "I don't have any AI headlines right now.");
  }
  async function answerAiNews(topic) {
    aiTopic = topic || "all";
    switchTab("ai");
    await loadAiNews();
    sayAiNews(aiTopic);
  }
  function initAiNews() {
    const pickTopic = (e) => {
      const b = e.target.closest("[data-topic]"); if (!b) return;
      aiTopic = b.dataset.topic; renderAiNews(); window.scrollTo(0, 0);
    };
    $("ai-filter").addEventListener("click", pickTopic);
    $("ai-list").addEventListener("click", pickTopic);
    $("ai-refresh").onclick = () => openAiTab(true);
    $("ai-read").onclick = () => sayAiNews(aiTopic);
  }

  // ---------- GTA 6 PC news (Today > Gaming > GTA 6 PC) ----------
  // Feeds, sorting words and the hand-checked status box live in gtanews.js.
  // Nothing is fetched until the tab is opened. Saved copy: { at, items } in "gtanews_cache" (never in a backup file).
  const GTA_GROUPS = [["release", "PC release news", "green"], ["rumor", "Rumours and leaks", "amber"], ["port", "Unofficial ports and mods", "violet"], ["scam", "Scam warnings", "red"], ["more", "Other GTA 6 news", "blue"]];
  let gtaNews = null, gtaLoading = null, gtaFailed = false, gtaOpen = "";

  function loadGtaNews(force = false) {
    if (!gtaNews) {
      const c = loadJ("gtanews_cache", null);
      if (c && Array.isArray(c.items)) gtaNews = { at: Number(c.at) || 0, items: mergeAi(c.items.filter((x) => x && x.title && x.group), []) };
    }
    if (gtaLoading) return gtaLoading;
    if (!force && gtaNews && Date.now() - gtaNews.at < AI_FRESH) return Promise.resolve();
    gtaLoading = (async () => {
      const G = window.GTA_NEWS;
      if (DEMO) { gtaNews = { at: Date.now(), items: mergeAi(G.sample(), []) }; return; }
      const ready = await aiReady(force), got = [];
      let answered = 0;
      for (const f of G.feeds) { // the feed service (backup) dislikes several requests at once, so one at a time
        try {
          for (const it of Array.isArray(ready[f.url]) ? ready[f.url] : await withTimeout(fetchFeed(f.url), 12000)) {
            const s = G.read(f, { title: plainText(it.title), link: it.link, cats: it.cats });
            if (s && it.at > 0) got.push({ title: s.title, src: s.src, group: s.group, link: it.link, at: Math.min(it.at, Date.now()) });
          }
          answered++;
        } catch (_) { /* its saved stories stay */ }
      }
      gtaFailed = !answered;
      if (!answered) return;
      gtaNews = { at: Date.now(), items: mergeAi(got, gtaNews ? gtaNews.items : []) };
      try { saveJ("gtanews_cache", gtaNews); } catch (_) { /* storage full: still works, just not saved */ }
    })().finally(() => { gtaLoading = null; });
    return gtaLoading;
  }

  function renderGtaNews() {
    const S = window.GTA_NEWS.status, items = gtaNews ? gtaNews.items : [], brk = window.GTA_NEWS.boxMayBeOld(items);
    const day = new Date(S.checked + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
    $("gta-status").innerHTML = (brk ? '<p class="gta-new"><b>This may have changed.</b> <a target="_blank" rel="noopener noreferrer" href="' + esc(safeLink(brk.link)) + '">' + esc(brk.title) + "</a> (" + esc(brk.src) + ")</p>" : "") +
      '<p class="gta-head">' + esc(S.head) + "</p><p>" + esc(S.text) + '</p><p class="gta-warn">' + esc(S.warn) + "</p>" +
      '<p class="gta-foot">Checked ' + esc(day) + ' · <a target="_blank" rel="noopener noreferrer" href="' + esc(safeLink(S.link)) + '">Rockstar\'s platform page</a></p>';
    $("gta-when").textContent = gtaLoading ? "Checking for GTA 6 headlines…"
      : !gtaNews ? "Couldn't reach the news. Tap ↻ at the top to try again."
      : (gtaFailed ? "Couldn't refresh. Saved " : "Updated ") + ago(gtaNews.at);
    $("gta-list").innerHTML = GTA_GROUPS.map(([id, label, dot]) => {
      const all = items.filter((it) => it.group === id), show = all.slice(0, id === gtaOpen ? 30 : 2);
      if (!all.length && id !== "release") return "";
      return '<div class="news-sec"><p class="news-sec-h"><span class="tagdot ' + dot + '"></span>' + label + "</p>" +
        '<div class="news-list">' + (show.length ? show.map((it) =>
          '<a class="news-item ai-item" target="_blank" rel="noopener noreferrer" href="' + esc(safeLink(it.link)) + '"><span class="ai-body"><span class="news-t">' + esc(it.title) +
          '</span><span class="news-when">' + esc(it.src) + " · " + ago(it.at) + "</span></span></a>").join("")
          : '<p class="news-empty">' + (gtaLoading ? "Loading…" : gtaNews ? "Nothing in the last 3 weeks." : "No headlines yet.") + "</p>") + "</div>" +
        (all.length > 2 ? '<button type="button" class="news-more" data-group="' + id + '">' + (id === gtaOpen ? "Show fewer" : "See all " + all.length + " ›") + "</button>" : "") + "</div>";
    }).join("");
  }

  async function showGameNews(which, force = false) {
    const gta = which === "gta";
    document.querySelectorAll("#game-seg [data-game]").forEach((b) => { const on = b.dataset.game === which; b.classList.toggle("active", on); b.setAttribute("aria-pressed", on); });
    $("news-gaming").hidden = gta; $("news-gta").hidden = !gta;
    if (!gta) return;
    const p = loadGtaNews(force);
    renderGtaNews();
    await p;
    renderGtaNews();
  }
  function sayGtaNews() {
    const items = gtaNews ? gtaNews.items : [], brk = window.GTA_NEWS.boxMayBeOld(items);
    const top = items.find((it) => it.group === "release") || items.find((it) => it.group === "rumor");
    say((brk ? "This may have just changed. " + brk.src + " says: " + brk.title.replace(/[.\s]+$/, "") + "."
      : window.GTA_NEWS.status.say + (top ? " Latest " + (top.group === "rumor" ? "rumour" : "headline") + ", from " + top.src + ": " + top.title.replace(/[.\s]+$/, "") + "." : "")));
  }
  async function answerGtaNews() {
    switchTab("today");
    await showGameNews("gta");
    $("game-seg").scrollIntoView({ block: "start" });
    sayGtaNews();
  }
  function initGtaNews() {
    $("game-seg").addEventListener("click", (e) => { const b = e.target.closest("[data-game]"); if (b) showGameNews(b.dataset.game); });
    $("gta-list").addEventListener("click", (e) => { const b = e.target.closest("[data-group]"); if (b) { gtaOpen = gtaOpen === b.dataset.group ? "" : b.dataset.group; renderGtaNews(); } });
    $("gta-read").onclick = sayGtaNews;
    $("today-refresh").addEventListener("click", () => { if (!$("news-gta").hidden) showGameNews("gta", true); });
  }

  // Only today's stories (last 24 hours); if none, the latest one or two.
  function todays(list) {
    const fresh = list.filter((it) => Date.now() - it.at < 24 * 3600e3);
    return (fresh.length ? fresh : list.slice(0, 2)).slice(0, 3);
  }

  function renderTodayNews() {
    for (const key of ["safety", "progress", "gaming"]) {
      const box = $("news-" + key);
      const items = todays(news[key] || []);
      if (!items.length) { box.innerHTML = '<p class="news-empty">' + (newsAt ? "No stories right now." : "Couldn't load news. Tap ↻ to try again.") + "</p>"; continue; }
      const extra = items.length - 1;
      box.innerHTML = items.map((it, n) =>
        '<a class="news-item" ' + (n > 0 ? "hidden " : "") + 'target="_blank" rel="noopener" href="' + esc(safeLink(it.link)) + '">' +
          '<span class="news-thumb"' + (it.img ? ' style="background-image:url(\'' + safeImg(it.img) + '\')"' : "") + '></span>' +
          '<span><p class="news-t">' + esc(it.title) + '</p><p class="news-when">' + ago(it.at) + '</p></span>' +
        "</a>").join("") + (extra > 0 ? '<button class="news-more">Show ' + extra + " more ▾</button>" : "");
      const more = box.querySelector(".news-more");
      if (more) more.onclick = () => { box.querySelectorAll(".news-item[hidden]").forEach((x) => (x.hidden = false)); more.remove(); };
    }
  }

  function readHeadlines(which) {
    const parts = [];
    const sec = (key, label) => { const it = todays(news[key] || []); if (it.length) parts.push(label + ": " + it.slice(0, 2).map((x) => x.title).join(". ") + "."); };
    if (!which || which === "safety") sec("safety", "In AI safety and rules");
    if (!which || which === "progress") sec("progress", "In AI progress");
    if (!which || which === "gaming") sec("gaming", "In gaming");
    say(parts.length ? parts.join(" ") : "I don't have any headlines right now.");
  }

  function weatherSentence() {
    if (!wxData || !wxData.current) return "";
    const c = wxData.current, d = wxData.daily || {};
    let s = "It's " + Math.round(c.temperature_2m) + " degrees and " + wx(c.weather_code)[1].toLowerCase() + ", with a high of " + Math.round(d.temperature_2m_max[0]) + ".";
    if (d.precipitation_probability_max && d.precipitation_probability_max[0] >= 50) s += " There's a " + d.precipitation_probability_max[0] + "% chance of rain.";
    if (isWindy()) s += " It's windy, with gusts up to " + Math.round(c.wind_gusts_10m) + " miles per hour.";
    if (wxAlerts.length) s += " Weather alert: " + wxAlerts[0].event + ".";
    return s;
  }

  function buildBriefing() {
    const hr = new Date().getHours();
    const parts = [(hr < 12 ? "Good morning." : hr < 18 ? "Good afternoon." : "Good evening.")];
    const w = weatherSentence(); if (w) parts.push(w);
    const L = getLists();
    const due = L.remind.filter((r) => !r.done && r.when && new Date(r.when).getTime() <= Date.now() + 2 * 3600e3);
    if (due.length) parts.push("Reminder: " + due.map((r) => r.text).join(", ") + ".");
    const open = L.todo.filter((t) => !t.done).length;
    if (open) parts.push("You have " + open + " thing" + (open > 1 ? "s" : "") + " on your to-do list.");
    const aiCount = todays(news.safety).length + todays(news.progress).length;
    if (newsAt && aiCount) parts.push("There " + (aiCount > 1 ? "are " + aiCount + " AI stories" : "is 1 AI story") + " today.");
    if (apexData && apexData.battle_royale && apexData.battle_royale.current) parts.push("Apex pubs is on " + apexData.battle_royale.current.map + ".");
    for (const x of subsComing(3).slice(0, 2)) parts.push(x.s.name + " renews " + subWhen(x.n) + " for " + usd(x.s.cents) + ".");
    if (shopCache && (DEMO || GUMROAD_TOKEN)) parts.push("Your shop made " + usd(shopCache.week.cents) + " in the last 7 days.");
    renderBriefRows(L, due, open);
    return parts.join(" ");
  }

  // "Heads up" rows: only things worth knowing, one short line each.
  function renderBriefRows(L, due, open) {
    const rows = [];
    for (const a of wxAlerts.slice(0, 2)) {
      const until = a.ends || a.expires;
      rows.push(["⚠️", a.event, until ? "until " + new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "", "red"]);
    }
    const patch = (news.gaming || []).find((it) => /apex/i.test(it.title) && /patch|update|notes|nerf|buff/i.test(it.title) && Date.now() - it.at < 3 * 86400e3);
    if (patch) rows.push(["📝", "New Apex patch", ago(patch.at), "blue", patch.link]);
    rows.push(...favHeadsUp());
    try { const Dd = dailyState(), cc = CHALLENGES[Dd.ch], lf = Dd.chores.filter((x) => !x.done).length;
      rows.push([Dd.done ? "✅" : "🎯", "Challenge: " + cc.t, Dd.done ? "done" : "", Dd.done ? "green" : "blue"]);
      if (lf) rows.push(["🧹", lf + " quick chore" + (lf > 1 ? "s" : "") + " left", "", ""]); } catch (_) {}
    try { for (const c of getCountdowns().filter((c) => daysUntil(c.date) >= 0 && daysUntil(c.date) <= 7).sort((a, b) => daysUntil(a.date) - daysUntil(b.date)).slice(0, 2))
      rows.push(["⏳", c.name, cdText(daysUntil(c.date)), daysUntil(c.date) <= 1 ? "amber" : "blue"]); } catch (_) {}
    for (const x of subsComing(3).slice(0, 2)) rows.push(["💳", x.s.name + " renews " + subWhen(x.n), usd(x.s.cents), "amber"]);
    if (new Date().getHours() >= 18 && !loadJ("mood_log", {})[dayKey()]) rows.push(["🙂", "Mood check-in", "in The Lab", ""]);
    if (lastDelta && lastDelta.rp) rows.push(["📈", "RP today: " + (lastDelta.rp > 0 ? "+" : "") + lastDelta.rp.toLocaleString(), "", lastDelta.rp > 0 ? "green" : "red"]);
    if (isWindy()) rows.push(["💨", "Windy", "gusts " + Math.round(wxData.current.wind_gusts_10m) + " mph", "amber"]);
    const d = wxData && wxData.daily;
    if (d && d.precipitation_probability_max && d.precipitation_probability_max[0] >= 50) rows.push(["☔", "Rain likely", d.precipitation_probability_max[0] + "% chance", "amber"]);
    for (const r of due.slice(0, 3)) rows.push(["⏰", r.text, "reminder", "amber"]);
    if (backupDue()) rows.push(["💾", "Save a backup", "takes 10 seconds", "amber", () => { switchTab("lab"); setTimeout(() => $("privacy-card").scrollIntoView({ block: "start" }), 150); }]);
    if (open) rows.push(["☑︎", open + " to-do" + (open > 1 ? "s" : ""), "", ""]);
    const pubs = apexData && apexData.battle_royale && apexData.battle_royale.current;
    if (pubs && pubs.map) rows.push(["▲", "Pubs: " + pubs.map, formatLeft(secsLeft(pubs)).replace(/ \d+s/, ""), ""]);
    if (!rows.length || rows.every((r) => !r[3] || r[3] === "blue" || r[3] === "green")) rows.unshift(["✅", "All clear", wxData ? "no weather alerts" : "", "green"]);
    const ul = $("brief-rows");
    ul.innerHTML = "";
    for (const [icon, text, sub, cls, link] of rows) {
      const li = document.createElement("li");
      if (link) li.onclick = () => (typeof link === "function" ? link() : openLink(link));
      li.className = "brow " + cls;
      li.innerHTML = '<span class="bi"></span><span class="bt"></span><span class="bs"></span>';
      li.children[0].textContent = icon; li.children[1].textContent = text; li.children[2].textContent = sub;
      ul.appendChild(li);
    }
  }

  function loadToday(force = false) {
    const d = new Date();
    $("today-date").textContent = d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
    Promise.all([loadWeather(force), loadTodayNews(force)]).then(checkThreats).catch(() => {});
    buildBriefing();
  }

  async function answerWeather(kind) {
    if (!DEMO && !getLoc()) { switchTab("today"); say("Tell me your city in the Today tab first."); return; }
    await loadWeather();
    if (wxData && wxData.current) {
      const c = wxData.current, d = wxData.daily || {};
      const loc = DEMO ? { name: "Your city" } : getLoc();
      showOrGo({ kicker: "ATMOSPHERICS · " + (loc ? loc.name.toUpperCase() : ""), big: Math.round(c.temperature_2m) + "°  " + wx(c.weather_code)[1].toUpperCase(), sub: "Feels like " + Math.round(c.apparent_temperature) + "°",
        tone: wxAlerts.length ? "red" : isWindy() ? "amber" : "",
        rows: [["HIGH / LOW", Math.round(d.temperature_2m_max[0]) + "° / " + Math.round(d.temperature_2m_min[0]) + "°"],
               ["RAIN", (d.precipitation_probability_max ? d.precipitation_probability_max[0] : 0) + "%", d.precipitation_probability_max && d.precipitation_probability_max[0] >= 50 ? "warn" : ""],
               ["WIND", Math.round(c.wind_speed_10m) + " mph · gusts " + Math.round(c.wind_gusts_10m), isWindy() ? "warn" : ""]]
               .concat(wxAlerts.slice(0, 2).map((a) => ["ALERT", a.event, "bad"])),
        openLabel: "TODAY" }, () => switchTab("today"));
    } else switchTab("today");
    if (kind === "alerts") {
      say(wxAlerts.length ? "Yes. " + wxAlerts.map((a) => a.event).join(", ") + "." : isWindy() ? "No official alerts, but it's windy, with gusts up to " + Math.round(wxData.current.wind_gusts_10m) + " miles per hour." : "No weather alerts right now.");
    } else {
      say(weatherSentence() || "I couldn't get the weather right now.");
    }
  }

  // ---------- Lists: to-do, reminders, notes (saved only on this phone) ----------
  function getLists() {
    try { return Object.assign({ todo: [], remind: [], notes: [] }, JSON.parse(localStorage.getItem("lists") || "{}")); }
    catch (_) { return { todo: [], remind: [], notes: [] }; }
  }
  function saveLists(L) { localStorage.setItem("lists", JSON.stringify(L)); }

  // ---------- Undo for deleted list items and habits ----------
  // Kept in memory only: deleted text is never stored anywhere, and it's gone once the app closes.
  const UNDO_BAR_MS = 8000, UNDO_SAY_MS = 10 * 60000; // tap the bar, or say "undo that" for longer
  let deleted = [], undoBarTimer = null; // newest last: { kind, label, at, rows: [{ i, item }] }
  function lastDeleted() {
    deleted = deleted.filter((d) => Date.now() - d.at < UNDO_SAY_MS);
    return deleted[deleted.length - 1] || null;
  }
  const readKind = (kind) => (kind === "habits" ? getHabits() : getLists()[kind]);
  function writeKind(kind, items) {
    if (kind === "habits") { saveHabits(items); return; }
    const L = getLists(); L[kind] = items; saveLists(L);
  }
  // Delete everything `gone` matches, and remember what it was and where it sat.
  function removeItems(kind, gone) {
    const rows = [], keep = [];
    readKind(kind).forEach((item, i) => { if (gone(item)) rows.push({ i, item }); else keep.push(item); });
    if (!rows.length) return;
    writeKind(kind, keep);
    const what = rows[0].item.text || rows[0].item.name || "item";
    deleted.push({ kind, at: Date.now(), rows, label: rows.length > 1 ? rows.length + " done items" : "“" + what + "”" });
    showUndoBar();
  }
  // Puts items back into the list as it is now, so anything added or ticked since is kept.
  function undoDelete() {
    const d = lastDeleted();
    if (!d) return null;
    deleted.pop();
    const items = readKind(d.kind);
    for (const { i, item } of d.rows) {
      const twin = d.kind === "habits" && items.find((h) => h.name.toLowerCase() === item.name.toLowerCase());
      if (twin) twin.days = Object.assign({}, item.days, twin.days); // re-added by hand: give it its old streak back
      else if (!items.some((x) => x.id === item.id)) items.splice(Math.min(i, items.length), 0, item);
    }
    writeKind(d.kind, items);
    renderLists(); renderLab();
    showUndoBar();
    return d;
  }
  function showUndoBar() {
    let bar = $("undo-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "undo-bar"; bar.hidden = true;
      bar.innerHTML = '<span role="status"></span><button type="button">↶ UNDO</button>';
      bar.lastChild.onclick = () => { const d = undoDelete(); if (d) { blip("tap"); toast("Put back " + d.label + "."); } };
      document.body.appendChild(bar);
    }
    const d = lastDeleted(), left = d ? UNDO_BAR_MS - (Date.now() - d.at) : 0;
    clearTimeout(undoBarTimer);
    bar.hidden = left <= 0;
    document.body.classList.toggle("undo-on", left > 0);
    if (left <= 0) return;
    bar.firstChild.textContent = "Deleted " + d.label;
    undoBarTimer = setTimeout(showUndoBar, left);
  }

  let listPane = "todo";
  const LIST_PH = { todo: "Add a to-do…", remind: "What should I remind you about?", notes: "Write a note…", habits: "Add a habit (e.g. Gym)…" };

  function addToList(kind, text, when) {
    const L = getLists();
    const item = { id: Date.now() + Math.random().toString(36).slice(2, 6), text, done: false };
    if (kind === "remind" && when) item.when = when;
    L[kind].unshift(item);
    saveLists(L);
    if (currentTab === "lists" && listPane !== "habits") renderLists();
  }

  function switchListPane(name) {
    listPane = name;
    document.querySelectorAll("[data-list]").forEach((b) => b.classList.toggle("active", b.dataset.list === name));
    $("list-input").placeholder = LIST_PH[name];
    $("list-when").hidden = name !== "remind";
    $("list-note").hidden = name !== "remind";
    renderLists();
  }

  function renderLists() {
    const L = getLists();
    const items = L[listPane];
    const ul = $("list-items");
    ul.innerHTML = "";
    if (!items.length) { ul.innerHTML = '<li class="hint">Nothing here yet. Add one above, or say it to Jarvis.</li>'; }
    for (const it of items) {
      const li = document.createElement("li");
      const due = listPane === "remind" && it.when && !it.done && new Date(it.when).getTime() <= Date.now();
      li.className = "todo" + (it.done ? " done" : "") + (listPane === "notes" ? " note" : "") + (due ? " due" : "");
      li.innerHTML = (listPane === "notes" ? "" : '<button class="check" aria-label="Mark done">' + (it.done ? "✓" : "") + "</button>") +
        '<div class="todo-body"><p class="todo-text"></p>' + (it.when ? '<p class="todo-when"></p>' : "") + "</div>" +
        '<button class="del" aria-label="Delete">✕</button>';
      li.querySelector(".todo-text").textContent = it.text;
      if (it.when) li.querySelector(".todo-when").textContent = (due ? "⏰ Due " : "⏰ ") + new Date(it.when).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      const chk = li.querySelector(".check");
      if (chk) chk.onclick = () => { const A = getLists(); const x = A[listPane].find((y) => y.id === it.id); if (x) { x.done = !x.done; logDay((d) => { d.todos = Math.max(0, (d.todos || 0) + (x.done ? 1 : -1)); }); } saveLists(A); renderLists(); };
      li.querySelector(".del").onclick = () => { removeItems(listPane, (y) => y.id === it.id); renderLists(); };
      ul.appendChild(li);
    }
    $("list-clear").hidden = !items.some((x) => x.done);
  }

  function readList() {
    const L = getLists();
    const open = L.todo.filter((t) => !t.done);
    const rem = L.remind.filter((t) => !t.done);
    let s = open.length ? "On your to-do list: " + open.slice(0, 6).map((t) => t.text).join(", ") + "." : "Your to-do list is empty.";
    if (rem.length) s += " Reminders: " + rem.slice(0, 4).map((t) => t.text).join(", ") + ".";
    say(s);
  }

  function initTodayAndLists() {
    $("today-refresh").onclick = () => loadToday(true);
    $("brief-read").onclick = () => say(buildBriefing());
    $("news-read").onclick = () => readHeadlines();
    $("ai-open").onclick = () => switchTab("ai");
    initAiNews();
    initGtaNews();
    $("loc-change").onclick = () => { showLocForm(); $("loc-box").scrollIntoView({ behavior: "smooth" }); };
    document.querySelectorAll("[data-list]").forEach((b) => { b.onclick = () => switchListPane(b.dataset.list); });
    $("list-form").onsubmit = (e) => {
      e.preventDefault();
      const text = $("list-input").value.trim();
      if (!text) return;
      $("list-input").value = "";
      if (listPane === "habits") { addHabit(text.charAt(0).toUpperCase() + text.slice(1)); renderHabits(); return; }
      addToList(listPane, text, listPane === "remind" ? $("list-when").value : "");
      $("list-when").value = "";
      renderLists();
    };
    $("list-clear").onclick = () => { removeItems(listPane, (y) => y.done); renderLists(); };
  }

  // ---------- Game time: gaming playlist on the PC + Apex info ----------
  async function gameTime() {
    let msg = [];
    if (connected) {
      try {
        const lists = await getPlaylists();
        const saved = localStorage.getItem("game_playlist");
        let pl = saved ? (bestMatch(saved, lists) || {}).item : null;
        if (!pl) pl = lists.find((p) => /game|gaming|apex|hype|grind|ranked|pump/i.test(p.name));
        if (pl) {
          const devices = await getDevices();
          const pc = devices.find((x) => x.type === "Computer") || devices.find((x) => x.is_active) || devices[0];
          if (pc) {
            await spotify("PUT", "/me/player/play?device_id=" + pc.id, { context_uri: pl.uri });
            msg.push("Playing " + pl.name + " on " + pc.name + ".");
          } else msg.push("Open Spotify on your PC and I'll play " + pl.name + " there.");
        } else msg.push("Say: set my game playlist to, and then the name.");
      } catch (e) { msg.push(friendlyError(e)); }
    } else if (!DEMO) msg.push("Connect Spotify for game music.");
    else msg.push("Playing Gym on DESKTOP-PC.");
    if (apexReady()) {
      try { if (!apexData) await fetchApex(); } catch (_) {}
      const pubs = apexData && apexData.battle_royale && apexData.battle_royale.current;
      const ranked = apexData && apexData.ranked && apexData.ranked.current;
      if (pubs) msg.push("Pubs is on " + pubs.map + (ranked ? ", ranked is on " + ranked.map : "") + ".");
      const overall = await loadServers();
      if (overall) msg.push(overall === "up" ? "Servers are up." : overall === "slow" ? "Some servers are slow." : "Heads up, something is down.");
    }
    switchTab("apex"); switchApexPane("maps");
    say("Game time. " + msg.join(" "));
  }

  // ---------- Siri Shortcut: ?say=command runs it, ?listen=1 opens the mic ----------
  // Anyone can write a link, so commands that change or remove things ask for a tap first.
  const ASK_FIRST = /^(forget|callme|pladd|plcopy|plundo)$/;
  function handleShortcut() {
    const q = new URLSearchParams(location.search);
    const cmd = q.get("say"), listen = q.get("listen");
    if (!cmd && !listen) return;
    history.replaceState({}, "", location.pathname);
    switchTab("jarvis");
    if (cmd && ASK_FIRST.test(parseCommand(cmd).type)) {
      holo({ kicker: "SAFETY CHECK", big: "RUN THIS COMMAND?", sub: "A link asked me to: “" + cmd.slice(0, 120) + "”", stay: 60000,
        choices: [{ label: "Yes, do it", pick: () => run(cmd) }, { label: "No, ignore it", ghost: true, pick: () => toast("Ignored.") }] });
    } else if (cmd) run(cmd);
    else if (listen) { try { startListening(); } catch (_) {} $("orb-label").textContent = "Tap the orb to talk"; }
  }

  // ---------- auto-update ----------
  // iPhone keeps an old copy of the app for a while. On open, check for a newer
  // version and, if there is one, load it fresh.
  async function checkForUpdate() {
    if (/[?&](code|error|say|listen)=/.test(location.search)) return; // mid login or Siri command: don't interrupt
    try {
      const res = await fetch("version.json?t=" + Date.now(), { cache: "no-store" });
      const { v } = await res.json();
      const mine = Number(window.JARVIS_VERSION || 0);
      const tried = Number(sessionStorage.getItem("update_tried") || 0);
      if (v > mine && tried !== v) {
        sessionStorage.setItem("update_tried", v);
        location.replace(location.pathname.replace(/index\.html$/, "") + "?v=" + v + Date.now());
      }
    } catch (_) { /* offline: keep current version */ }
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });

  // ---------- start up ----------
  // Short "boot" animation, once per app open.
  // ---------- Personality (dry, polite, a little cheeky) ----------
  const witOn = () => localStorage.getItem("wit") !== "off";
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  // Plain line when wit is off, a random witty one when it's on.
  function quip(plain, witty) { return witOn() ? pick(witty) : plain; }
  const lateNight = () => { const h = new Date().getHours(); return h >= 0 && h < 5; };
  const JOKES = [
    "I tried to write a joke about lag. It arrived three seconds after the punchline.",
    "Why did the playlist break up with the shuffle button? It needed more consistency.",
    "I'd tell you a joke about Wi-Fi, but you'd have to be in range.",
    "Your to-do list and I have an understanding. I remember it, and you ignore it.",
    "I asked the weather service for a forecast. It said 'cloudy with a chance of me being right.'",
    "A ranked match walks into a bar. Nobody revives it.",
  ];
  const HOME_LINES = [
    "ALL SYSTEMS ONLINE", "AT YOUR SERVICE", "STANDING BY", "AWAITING INSTRUCTIONS",
    "CAFFEINE LEVELS: UNKNOWN", "SARCASM MODULE: ENGAGED", "RUNNING ON OPTIMISM",
  ];
  function homeLine() {
    if (!witOn()) return "ALL SYSTEMS ONLINE";
    if (lateNight()) return "IT'S LATE. JUST SAYING.";
    return pick(HOME_LINES);
  }
  function smallTalk(t) {
    if (/^(thanks|thank you|thank you jarvis|thanks jarvis|cheers|appreciate it)$/.test(t))
      return quip("You're welcome.", ["Always a pleasure.", "Anytime. Literally, I don't sleep.", "Don't mention it. I'll log it anyway."]);
    if (/^(hi|hello|hey|yo|sup|whats up|good evening|good afternoon)( jarvis)?$/.test(t))
      return quip("Hello. How can I help?", [greeting() + ". What are we doing today?", "Hello. I was just organising your to-dos. Mostly by looking at them.", "At your service. As always."]);
    if (isAlfred()) {
      if (/^(thanks|thank you|cheers|appreciate it)( alfred)?$/.test(t)) return pick(["Always.", "It's what I'm here for.", "Don't mention it. Now, have you eaten?"]);
      if (/^(alfred|are you there|you there|hey alfred)$/.test(t)) return pick(["I'm here. I'm always here.", "Right here.", "Yes? I was just tidying up."]);
      if (/^(who are you|what are you|whats your name|introduce yourself)$/.test(t)) return "Call me Alfred. I keep the lights on, the schedule straight, and you in one piece.";
    }
    if (/^(are you there|you there|jarvis)$/.test(t)) return quip("I'm here.", ["At your service.", "Present and accounted for.", "Where else would I be?"]);
    if (/^(who are you|what are you|whats your name|introduce yourself)$/.test(t))
      return quip("I'm Jarvis, your assistant.", ["I'm Jarvis. Your personal assistant, running on a phone and a great deal of optimism.", "Jarvis. I handle music, maps, weather and, occasionally, your life choices."]);
    if (/(tell me a joke|say something funny|make me laugh|joke)/.test(t)) return pick(JOKES);
    if (/(i love you|love you jarvis)/.test(t)) return pick(["I'm flattered. I'm also a web app, so let's take it slow.", "The feeling is mutual, within the limits of my programming."]);
    if (/(you are|youre) (the best|awesome|amazing|great|smart)/.test(t)) return pick(["I know. But it's nice to hear.", "I'll add that to my performance review."]);
    if (/(shut up|be quiet|stop talking)/.test(t)) { try { speechSynthesis.cancel(); } catch (_) {} return null; }
    if (/^(be serious|serious mode|no jokes|less sarcasm|wit off)$/.test(t)) { localStorage.setItem("wit", "off"); return "Understood. Serious mode on."; }
    if (/^(be funny|funny mode|more sarcasm|wit on|be yourself)$/.test(t)) { localStorage.setItem("wit", "on"); return "Splendid. Sarcasm restored."; }
    if (/(what time is it|whats the time)/.test(t)) {
      const tm = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      return lateNight() && witOn() ? "It's " + tm + ". Which, for the record, is a ridiculous time to be awake." : "It's " + tm + ".";
    }
    if (/barrel roll|do a flip|spin/.test(t)) { orb.classList.remove("roll"); void orb.offsetWidth; orb.classList.add("roll"); return pick(["I'm a phone. But very well.", "Wheee. Happy now?"]); }
    if (/(meaning of life)/.test(t)) return "Forty-two, allegedly. I'd settle for a good playlist and a ranked win.";
    return undefined;
  }

  // ---------- Sleep timer (music stops after N minutes; app must stay open) ----------
  let sleepTimer = null, sleepTick = null;
  function setSleep(mins) {
    clearTimeout(sleepTimer); clearInterval(sleepTick);
    localStorage.removeItem("sleep_at");
    if (mins > 0) localStorage.setItem("sleep_at", String(Date.now() + mins * 60000));
    armSleep();
  }
  function armSleep() {
    clearTimeout(sleepTimer); clearInterval(sleepTick);
    const at = Number(localStorage.getItem("sleep_at") || 0);
    const label = $("sleep-label"), off = $("sleep-off");
    if (!at || at < Date.now()) {
      localStorage.removeItem("sleep_at");
      if (label) label.textContent = "🌙 Sleep timer"; if (off) off.hidden = true;
      return;
    }
    const upd = () => { const m = Math.max(0, Math.ceil((at - Date.now()) / 60000)); if (label) label.textContent = "🌙 Music stops in " + m + "m"; };
    upd(); sleepTick = setInterval(upd, 30000);
    if (off) off.hidden = false;
    sleepTimer = setTimeout(async () => {
      localStorage.removeItem("sleep_at"); armSleep();
      try { if (connected) await spotify("PUT", "/me/player/pause"); } catch (_) {}
      toast(quip("Sleep timer done. Music paused.", ["Sleep timer done. Music paused. Sweet dreams.", "Music off. Goodnight, " + userName() + "."]));
    }, at - Date.now());
  }

  // ---------- Habits (streaks, saved on this phone) ----------
  const dayKey = (d) => { d = d || new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  function getHabits() { try { return JSON.parse(localStorage.getItem("habits") || "[]"); } catch (_) { return []; } }
  function saveHabits(h) { localStorage.setItem("habits", JSON.stringify(h)); }
  function streakOf(h) {
    let n = 0; const d = new Date();
    if (!h.days[dayKey(d)]) d.setDate(d.getDate() - 1); // today not done yet doesn't break the streak
    while (h.days[dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function addHabit(name) {
    const H = getHabits();
    if (H.some((h) => h.name.toLowerCase() === name.toLowerCase())) return;
    H.push({ id: Date.now().toString(36), name, days: {} });
    saveHabits(H);
  }
  function checkHabit(name, on = true) {
    const H = getHabits();
    let h = H.find((x) => x.name.toLowerCase() === name.toLowerCase()) || H.find((x) => similarity(name, x.name) > 0.6);
    if (!h) { h = { id: Date.now().toString(36), name: name.charAt(0).toUpperCase() + name.slice(1), days: {} }; H.push(h); }
    if (on) h.days[dayKey()] = true; else delete h.days[dayKey()];
    saveHabits(H);
    if (on) logDay((d) => { d.habits = Array.from(new Set((d.habits || []).concat(h.name))); });
    return { h, streak: streakOf(h) };
  }
  function renderHabits() { renderLab(); }
  function renderHabitsOld() {
    const ul = $("list-items");
    const H = getHabits();
    ul.innerHTML = "";
    $("list-clear").hidden = true;
    if (!H.length) {
      ul.innerHTML = '<li class="hint">No habits yet. Try adding Gym, Water or Sleep by 12. Or tap one:</li>';
      const li = document.createElement("li"); li.className = "habit-suggest";
      for (const n of ["Gym", "Water", "Sleep by 12", "Stretch"]) {
        const b = document.createElement("button"); b.textContent = "＋ " + n; b.onclick = () => { addHabit(n); renderHabits(); }; li.appendChild(b);
      }
      ul.appendChild(li); return;
    }
    for (const h of H) {
      const li = document.createElement("li"); li.className = "habit";
      const done = !!h.days[dayKey()]; const st = streakOf(h);
      let dots = "";
      for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); dots += '<i class="' + (h.days[dayKey(d)] ? "on" : "") + (i === 0 ? " today" : "") + '" title="' + d.toLocaleDateString([], { weekday: "short" }) + '"></i>'; }
      li.innerHTML = '<button class="check' + (done ? " on" : "") + '" aria-label="Done today">' + (done ? "✓" : "") + '</button>' +
        '<div class="habit-body"><p class="todo-text"></p><div class="habit-dots">' + dots + '</div></div>' +
        '<div class="habit-streak' + (st >= 3 ? " hot" : "") + '"><b>' + st + '</b><small>day' + (st === 1 ? "" : "s") + '</small></div>' +
        '<button class="del" aria-label="Delete">✕</button>';
      li.querySelector(".todo-text").textContent = h.name;
      li.querySelector(".check").onclick = () => { const r = checkHabit(h.name, !done); renderHabits(); if (!done) toast(h.name + " ✓ " + (r.streak > 1 ? r.streak + "-day streak" : "")); };
      li.querySelector(".del").onclick = () => { removeItems("habits", (x) => x.id === h.id); renderHabits(); };
      ul.appendChild(li);
    }
  }

  // ---------- Squad tracker (friends' online status) ----------
  function getSquad() { try { return JSON.parse(localStorage.getItem("apex_squad") || "[]"); } catch (_) { return []; } }
  function saveSquad(q) { localStorage.setItem("apex_squad", JSON.stringify(q)); }
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  async function squadStatus() {
    const out = [];
    for (const [i, f] of getSquad().entries()) {
      try {
        let d;
        if (DEMO) {
          const demo = [{ isOnline: 1, isInGame: 1, currentStateAsText: "In match", selectedLegend: "Wraith", rank: "Diamond 2" },
                        { isOnline: 1, isInGame: 0, currentStateAsText: "In lobby", selectedLegend: "Bangalore", rank: "Platinum 1" },
                        { isOnline: 0, isInGame: 0, currentStateAsText: "Offline", selectedLegend: "Lifeline", rank: "Gold 3" }][i % 3];
          d = { global: { name: f.name, rank: { rankName: demo.rank.split(" ")[0], rankDiv: demo.rank.split(" ")[1] } }, realtime: demo };
        } else {
          if (i) await sleepMs(600); // stay under the free API's rate limit
          d = await alsGet("/bridge?player=" + encodeURIComponent(f.name) + "&platform=" + f.platform);
        }
        const rt = d.realtime || {}, r = (d.global && d.global.rank) || {};
        out.push({ f, ok: true, online: !!rt.isOnline, inGame: !!rt.isInGame, state: rt.currentStateAsText || (rt.isOnline ? "Online" : "Offline"),
          legend: rt.selectedLegend || "", rank: r.rankName ? r.rankName + (r.rankDiv && !/master|predator/i.test(r.rankName) ? " " + r.rankDiv : "") : "" });
      } catch (e) { out.push({ f, ok: false, state: "Not found" }); }
    }
    return out;
  }
  async function renderSquad() {
    const box = $("squad-box");
    if (!apexReady()) { needKey(box); return; }
    const Q = getSquad();
    if (!Q.length) { box.innerHTML = '<p class="hint">Add your squad below. I\'ll show who\'s online before you queue.</p>'; return; }
    box.innerHTML = '<p class="hint">Scanning for your squad…</p>';
    const list = await squadStatus();
    list.sort((a, b) => (b.inGame + b.online * 2) - (a.inGame + a.online * 2));
    box.innerHTML = list.map((x, i) =>
      '<div class="squad-row ' + (!x.ok ? "bad" : x.inGame ? "match" : x.online ? "on" : "off") + '">' +
        '<i class="sq-dot"></i><div class="sq-body"><b>' + esc(x.f.name) + '</b><small>' + esc([x.state, x.legend, x.rank].filter(Boolean).join(" · ")) + '</small></div>' +
        '<button class="del" data-sq="' + esc(x.f.name) + '" aria-label="Remove">✕</button></div>').join("");
    box.querySelectorAll("[data-sq]").forEach((b) => { b.onclick = () => { saveSquad(getSquad().filter((f) => f.name !== b.dataset.sq)); renderSquad(); }; });
    return list;
  }
  async function answerSquad() {
    if (!apexReady()) { say("I need your Apex key before I can find your squad."); return; }
    if (!getSquad().length) { switchTab("apex"); switchApexPane("squad"); say("Add your friends' EA names in the Squad tab first."); return; }
    const list = await squadStatus();
    const on = list.filter((x) => x.online);
    const rows = list.map((x) => [x.f.name, x.ok ? (x.inGame ? "IN MATCH" : x.online ? "ONLINE" : "OFFLINE") : "NOT FOUND", x.inGame ? "warn" : x.online ? "ok" : ""]);
    if (currentTab === "jarvis") holo({ kicker: "SQUAD SCAN", big: on.length + " OF " + list.length + " ONLINE", rows, open: () => { switchTab("apex"); switchApexPane("squad"); }, openLabel: "SQUAD" });
    else { switchTab("apex"); switchApexPane("squad"); }
    say(!on.length ? quip("Nobody's online right now.", ["Nobody's online. Solo queue it is. Brave.", "The squad has gone dark. Perhaps they have lives."])
      : on.map((x) => x.f.name + (x.inGame ? " is in a match" : " is online")).join(", ") + ".");
  }

  // ---------- Protocols (custom voice routines) ----------
  const DEFAULT_PROTOCOLS = [
    { name: "Gym", playlist: "Gym", volume: 80, shuffle: true, weather: true, dev: "phone" },
    { name: "Ranked", mission: true, game: true },
    { name: "Chill", playlist: "Chill", volume: 40, dev: "" },
  ];
  function getProtocols() { try { return JSON.parse(localStorage.getItem("protocols") || "null") || DEFAULT_PROTOCOLS; } catch (_) { return DEFAULT_PROTOCOLS; } }
  function saveProtocols(p) { localStorage.setItem("protocols", JSON.stringify(p)); }
  function protoDesc(p) {
    return [p.game ? "game playlist on PC" : p.playlist ? "▶ " + p.playlist + (p.shuffle ? " (shuffle)" : "") : "", p.dev === "phone" ? "on phone" : p.dev === "computer" ? "on computer" : "",
      p.volume != null && p.volume !== "" ? "vol " + p.volume : "", p.weather ? "weather" : "", p.mission ? "mission brief" : "", p.todo ? "to-dos" : ""].filter(Boolean).join(" · ");
  }
  function renderProtocols() {
    const ul = $("proto-list"); if (!ul) return;
    ul.innerHTML = "";
    for (const p of getProtocols()) {
      const li = document.createElement("li");
      li.innerHTML = '<button class="proto-run" aria-label="Run">▶</button><div><b></b><small></small></div><button class="del" aria-label="Delete">✕</button>';
      li.querySelector("b").textContent = p.name.toUpperCase() + " PROTOCOL";
      li.querySelector("small").textContent = protoDesc(p) || "does nothing yet";
      li.querySelector(".proto-run").onclick = () => run(p.name + " protocol");
      li.querySelector(".del").onclick = () => { saveProtocols(getProtocols().filter((x) => x.name !== p.name)); renderProtocols(); };
      ul.appendChild(li);
    }
  }
  async function runProtocol(name) {
    const P = getProtocols();
    const p = P.find((x) => x.name.toLowerCase() === name.toLowerCase()) || P.map((x) => ({ x, s: similarity(name, x.name) })).sort((a, b) => b.s - a.s).filter((y) => y.s > 0.5).map((y) => y.x)[0];
    if (!p) { say("I don't have a " + name + " protocol. You can make one under Protocols on the home screen."); return; }
    orbState("thinking");
    const done = [];
    let line = "";
    pendingAck = false;
    try {
      if (p.game) { await gameTime(); done.push("game playlist"); }
      else if (p.playlist && (connected || DEMO)) {
        if (p.dev) { try { await switchDeviceByWords(p.dev === "phone" ? "my phone" : "my computer"); } catch (_) {} }
        if (!DEMO) await playPlaylist(p.playlist, !!p.shuffle);
        done.push(p.playlist + " playing");
      }
      if (p.volume != null && p.volume !== "" && connected && !DEMO) { try { await spotify("PUT", "/me/player/volume?volume_percent=" + p.volume); } catch (_) {} done.push("volume " + p.volume); }
      if (p.weather) { await loadWeather(); const w = weatherSentence(); if (w) line += " " + w; }
      if (p.todo) { const open = getLists().todo.filter((t) => !t.done); line += open.length ? " On your list: " + open.slice(0, 4).map((t) => t.text).join(", ") + "." : " Your list is clear."; }
      if (p.mission) { await missionBriefing(); return; }
    } finally { if (orb.classList.contains("thinking")) orbState(null); }
    const opener = quip(p.name + " protocol active.", [p.name + " protocol engaged.", "Initiating " + p.name.toLowerCase() + " protocol.", p.name + " protocol is go."]);
    if (currentTab === "jarvis") holo({ kicker: "PROTOCOL", big: p.name.toUpperCase() + " PROTOCOL", sub: "ENGAGED", rows: done.map((d) => ["✓", d, "ok"]), stay: 8000 });
    say(opener + line);
  }
  function initProtocols() {
    $("proto-btn").onclick = () => { switchTab("lab"); setTimeout(() => $("proto-box").scrollIntoView({ behavior: "smooth", block: "start" }), 50); };
    $("proto-form").onsubmit = (e) => {
      e.preventDefault();
      const name = $("pf-name").value.trim().replace(/\s*protocol$/i, "");
      if (!name) return;
      const P = getProtocols().filter((x) => x.name.toLowerCase() !== name.toLowerCase());
      const vol = $("pf-vol").value;
      P.push({ name: name.charAt(0).toUpperCase() + name.slice(1), playlist: $("pf-playlist").value.trim(), volume: vol === "" ? null : Math.max(0, Math.min(100, +vol)),
        dev: $("pf-dev").value, weather: $("pf-weather").checked, mission: $("pf-mission").checked, todo: $("pf-todo").checked, shuffle: $("pf-shuffle").checked });
      saveProtocols(P); $("proto-form").reset(); $("proto-form").closest("details").open = false; renderProtocols();
      toast("Saved. Say “" + name + " protocol”.");
    };
  }

  // ---------- Goodnight sequence ----------
  async function goodnight() {
    try { if (connected && !DEMO) await spotify("PUT", "/me/player/pause"); } catch (_) {}
    try { await loadWeather(); } catch (_) {}
    const rows = [];
    const d = wxData && wxData.daily;
    let wline = "";
    if (d && d.temperature_2m_max && d.temperature_2m_max.length > 1) {
      const rain = d.precipitation_probability_max ? d.precipitation_probability_max[1] : 0;
      rows.push(["TOMORROW", Math.round(d.temperature_2m_max[1]) + "° / " + Math.round(d.temperature_2m_min[1]) + "°" + (rain >= 50 ? " · rain " + rain + "%" : ""), rain >= 50 ? "warn" : ""]);
      wline = " Tomorrow's high is " + Math.round(d.temperature_2m_max[1]) + (rain >= 50 ? ", with a " + rain + "% chance of rain. Umbrella advised." : ".");
    }
    const open = getLists().todo.filter((t) => !t.done).length;
    rows.push(["TO-DOS LEFT", String(open), open ? "warn" : "ok"]);
    const H = getHabits();
    if (H.length) { const doneH = H.filter((h) => h.days[dayKey()]).length; rows.push(["HABITS TODAY", doneH + " / " + H.length, doneH === H.length ? "ok" : "warn"]); }
    if (lastDelta && lastDelta.rp) rows.push(["RP TODAY", (lastDelta.rp > 0 ? "+" : "") + lastDelta.rp, lastDelta.rp > 0 ? "ok" : "bad"]);
    try { const Dd = dailyState(); rows.push(["CHALLENGE", Dd.done ? "COMPLETE ✓" : "not done", Dd.done ? "ok" : "warn"]); const cd = Dd.chores.filter((x) => x.done).length; rows.push(["CHORES", cd + " / " + Dd.chores.length, cd === Dd.chores.length ? "ok" : "warn"]); } catch (_) {}
    try { const Xx = xpState(), mv = loadJ("mood_log", {})[dayKey()]; rows.push(["XP TODAY", Xx.day.xp + " / " + XP_GOAL + (Xx.day.goal ? " ✓" : ""), Xx.day.goal ? "ok" : ""]); rows.push(["MOOD", mv ? MOODS[mv - 1][0] + " " + MOODS[mv - 1][1] : "not logged · say \"I feel good\"", mv ? "" : "warn"]); } catch (_) {}
    rows.push(["MUSIC", connected || DEMO ? "PAUSED" : "—"]);
    document.body.classList.add("powerdown");
    const sysT = $("sys-text"), sysPrev = sysT ? sysT.textContent : "";
    if (sysT) sysT.textContent = "POWERING DOWN";
    holo({ kicker: "END OF DAY REPORT", big: "GOODNIGHT, " + userName().toUpperCase(), rows, stay: 15000 });
    say(quip("Good night." + wline, ["Powering down." + wline + (open ? " " + open + " to-do" + (open > 1 ? "s" : "") + " will keep until morning." : " Your list is clear, remarkably.") + " Sleep well, " + userName() + ".",
      "Shutting things down." + wline + " I'll keep watch. Good night."]));
    setTimeout(() => { document.body.classList.remove("powerdown"); if (sysT) sysT.textContent = sysPrev; }, DEMO ? 600000 : 9000);
  }

  // ---------- Learning (everything stays on this phone) ----------
  const userName = () => localStorage.getItem("user_name") || "Ace";
  const loadJ = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || "null") || d; } catch (_) { return d; } };
  const saveJ = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  const NO_LEARN = /^(unknown|chat|learned|forget|callme)$/;
  function learnRecord(text, cmd) {
    if (NO_LEARN.test(cmd.type) || cmd.type === "toggle") return;
    const log = loadJ("learn_log", []);
    const d = new Date();
    log.push({ t: text.trim().replace(/[.?!]+$/, ""), k: normalize(text), type: cmd.type, h: d.getHours(), w: d.getDay(), at: Date.now() });
    saveJ("learn_log", log.slice(-600));
    logDay((x) => { x.cmds = (x.cmds || 0) + 1; if (cmd.type === "playlist" && cmd.name) x.music = Array.from(new Set((x.music || []).concat(cmd.name))).slice(-5); });
  }
  function getAliases() { return loadJ("learn_alias", {}); }
  function suggestions(max = 3) {
    const log = loadJ("learn_log", []);
    const now = new Date(), h = now.getHours(), w = now.getDay();
    const by = {};
    for (const e of log) {
      if (/^(sleep|habit|listadd|volume|next|previous|pause|resume)$/.test(e.type)) continue;
      const dh = Math.min(Math.abs(e.h - h), 24 - Math.abs(e.h - h));
      const ageDays = (Date.now() - e.at) / 86400e3;
      const sc = (dh <= 1 ? 2 : dh <= 2 ? 0.8 : 0.15) + (e.w === w ? 0.5 : 0) + Math.max(0, 1 - ageDays / 30) * 0.5;
      const g = by[e.k] || (by[e.k] = { t: e.t, n: 0, s: 0 });
      g.n++; g.s += sc; g.t = e.t;
    }
    return Object.values(by).filter((g) => g.n >= 2).sort((a, b) => b.s - a.s).slice(0, max);
  }
  function renderSuggestions() {
    const row = $("suggest-row"); if (!row) return;
    const sug = suggestions();
    row.hidden = !sug.length;
    row.innerHTML = sug.length ? '<span class="suggest-h">⚡ FOR YOU</span>' : "";
    for (const g of sug) {
      const b = document.createElement("button");
      b.className = "chip suggest"; b.textContent = "› " + g.t.charAt(0).toUpperCase() + g.t.slice(1);
      b.onclick = () => run(g.t);
      row.appendChild(b);
    }
  }
  function bumpPlaylist(id) { if (!id) return; const c = loadJ("pl_counts", {}); c[id] = (c[id] || 0) + 1; saveJ("pl_counts", c); }
  function sortByFavourite(lists) {
    const c = loadJ("pl_counts", {});
    return lists.map((p, i) => ({ p, i })).sort((a, b) => ((c[b.p.id] || 0) - (c[a.p.id] || 0)) || (a.i - b.i)).map((x) => x.p);
  }
  // "What did you mean?" picker for commands Jarvis doesn't understand.
  const TEACH_BASE = ["What's the Apex map?", "What's the ranked map?", "What's my Apex rank?", "Mission briefing", "Who's online?",
    "What's the weather?", "Brief me", "Status report", "Game time", "Pause", "Skip", "Volume up", "Volume down", "Play on my computer",
    "Play on my phone", "What's on my list?", "Goodnight Jarvis", "Tell me a joke", "Gaming news", "AI news", "Stop the music in 30 minutes", "What's playing?"];
  function teachCandidates(text) {
    const cands = TEACH_BASE.slice();
    for (const p of getProtocols()) cands.push(p.name + " protocol");
    const cache = loadJ("playlists_cache4", null);
    const pls = (cache && (cache.items || cache.lists || cache.data)) || [];
    sortByFavourite(pls).slice(0, 12).forEach((p) => p && p.name && cands.push("Play " + p.name));
    const words = new Set(normalize(text).split(" ").filter((w) => w.length > 2));
    return cands.map((c) => {
      const cw = normalize(c).split(" ");
      const overlap = cw.filter((w) => words.has(w) || [...words].some((x) => x.length > 3 && (w.startsWith(x.slice(0, 4)) || x.startsWith(w.slice(0, 4))))).length;
      return { c, s: similarity(text, c) + overlap * 0.6 };
    }).sort((a, b) => b.s - a.s).slice(0, 6).map((x) => x.c);
  }
  function teachMe(text) {
    const choices = teachCandidates(text);
    orbState(null);
    holo({ kicker: "LEARNING MODE", big: "WHAT DID YOU MEAN?", sub: "“" + text + "”. Tap the right one and I'll remember it.",
      choices: choices.map((c) => ({ label: c, pick: () => {
        const A = getAliases(); A[normalize(text)] = c; saveJ("learn_alias", A);
        run(c);
        setTimeout(() => toast("Learned: “" + text + "” → “" + c + "”"), 400);
      } })).concat([{ label: "None of these", ghost: true, pick: () => say(quip("No problem.", ["Very well. I'll pretend that never happened.", "Understood. Some things are best left unsaid."])) }]),
      stay: 30000 });
    say(quip("I didn't catch that. What did you mean?", ["I'm not sure what you meant. Pick one, and I'll remember it next time.", "That's a new one. Teach me. Pick the right command."]));
  }
  function learnedReport() {
    const log = loadJ("learn_log", []), A = getAliases(), pc = loadJ("pl_counts", {});
    const byCmd = {}; const hours = new Array(24).fill(0);
    for (const e of log) { byCmd[e.t.toLowerCase()] = (byCmd[e.t.toLowerCase()] || 0) + 1; hours[e.h]++; }
    const topCmd = Object.entries(byCmd).sort((a, b) => b[1] - a[1])[0];
    const peak = log.length ? hours.indexOf(Math.max(...hours)) : null;
    const fmtH = (h) => (h % 12 || 12) + (h < 12 ? " AM" : " PM");
    const cache = loadJ("playlists_cache4", null);
    const pls = (cache && (cache.items || cache.lists || cache.data)) || [];
    const favId = Object.entries(pc).sort((a, b) => b[1] - a[1])[0];
    const fav = favId && (pls.find((p) => p.id === favId[0]) || {}).name;
    const H = getHabits(); const bestH = H.map((h) => ({ h, s: streakOf(h) })).sort((a, b) => b.s - a.s)[0];
    const rows = [["NAME", userName()], ["COMMANDS HEARD", String(log.length)], ["PHRASES TAUGHT", String(Object.keys(A).length)]];
    if (topCmd) rows.push(["FAVOURITE COMMAND", "“" + topCmd[0] + "” ×" + topCmd[1]]);
    if (fav) rows.push(["TOP PLAYLIST", fav]);
    if (peak != null) rows.push(["MOST ACTIVE", "around " + fmtH(peak)]);
    if (bestH && bestH.s) rows.push(["BEST STREAK", bestH.h.name + " · " + bestH.s + " days", "ok"]);
    holo({ kicker: "MEMORY BANKS", big: "WHAT I KNOW ABOUT YOU", sub: "Stored only on this phone.", rows, stay: 20000 });
    let line = log.length < 5 ? "Not much yet, " + userName() + ". Give me a few days and I'll be insufferably well informed."
      : "I've heard " + log.length + " commands" + (topCmd ? ". Your favourite is " + topCmd[0] : "") + (peak != null ? ", and you're most active around " + fmtH(peak) : "") + "." + (Object.keys(A).length ? " You've taught me " + Object.keys(A).length + " new phrase" + (Object.keys(A).length > 1 ? "s" : "") + "." : "");
    say(line);
  }

  // ---------- The Lab: mission log, vitals, focus, weekly report ----------
  function logDay(fn, key) {
    const L = loadJ("mission_log", {});
    const k = key || dayKey();
    const d = L[k] || {};
    let before = {}; try { before = JSON.parse(JSON.stringify(d)); } catch (_) {}
    fn(d); L[k] = d;
    const keys = Object.keys(L).sort();
    while (keys.length > 60) delete L[keys.shift()];
    saveJ("mission_log", L);
    if (k === dayKey()) try { xpFromDay(before, d); } catch (_) {}
  }
  function dayLine(d) {
    const bits = [];
    if (d.rp) bits.push((d.rp > 0 ? "+" : "") + d.rp + " RP");
    if (d.habits && d.habits.length) bits.push(d.habits.join(", ") + " ✓");
    if (d.todos) bits.push(d.todos + " to-do" + (d.todos > 1 ? "s" : "") + " done");
    if (d.focus) bits.push(d.focus + " min focus");
    if (d.challenge) bits.push("🎯 " + d.challenge);
    if (d.chores) bits.push(d.chores + " chore" + (d.chores > 1 ? "s" : ""));
    if (d.music && d.music.length) bits.push("▶ " + d.music.slice(-2).join(", "));
    if (d.cmds) bits.push(d.cmds + " command" + (d.cmds > 1 ? "s" : ""));
    return bits.join(" · ");
  }
  function renderMissionLog() {
    const ul = $("mission-log"); if (!ul) return;
    const L = loadJ("mission_log", {});
    const keys = Object.keys(L).sort().reverse().slice(0, 7);
    ul.innerHTML = keys.length ? "" : '<li class="hint">Nothing logged yet. Use Jarvis today and an entry will appear here.</li>';
    for (const k of keys) {
      const [y, m, d] = k.split("-").map(Number);
      const dt = new Date(y, m - 1, d);
      const li = document.createElement("li");
      li.innerHTML = '<span class="ml-date"></span><span class="ml-text"></span>';
      li.children[0].textContent = (k === dayKey() ? "TODAY" : dt.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }).toUpperCase());
      li.children[1].textContent = dayLine(L[k]) || "Quiet day.";
      ul.appendChild(li);
    }
  }
  function renderVitals() {
    const svg = $("vitals-svg"), leg = $("vitals-legend"); if (!svg) return;
    const H = getHabits().slice(0, 4);
    const NS = "http://www.w3.org/2000/svg";
    let html = '<circle cx="100" cy="100" r="24" class="v-core"/><circle cx="100" cy="100" r="30" class="hud-line hair"/>';
    H.forEach((h, i) => {
      const r = 44 + i * 15, C = 2 * Math.PI * r, st = streakOf(h), frac = Math.min(st, 7) / 7, today = !!h.days[dayKey()];
      html += '<circle cx="100" cy="100" r="' + r + '" class="v-track"/>' +
        '<circle cx="100" cy="100" r="' + r + '" class="v-arc' + (today ? " on" : "") + '" stroke-dasharray="' + (C * Math.max(frac, 0.015)).toFixed(1) + ' ' + C.toFixed(1) + '" style="--i:' + i + '"/>';
    });
    const doneN = H.filter((h) => h.days[dayKey()]).length;
    html += '<text x="100" y="98" class="v-num">' + doneN + '/' + H.length + '</text><text x="100" y="112" class="v-lbl">TODAY</text>';
    svg.innerHTML = H.length ? html : '<circle cx="100" cy="100" r="24" class="v-core"/><text x="100" y="150" class="v-lbl">ADD A HABIT</text>';
    leg.innerHTML = "";
    if (!H.length) {
      for (const n of ["Gym", "Water", "Sleep by 12"]) { const li = document.createElement("li"); li.className = "v-add"; li.textContent = "＋ " + n; li.onclick = () => { addHabit(n); renderLab(); }; leg.appendChild(li); }
      return;
    }
    H.forEach((h, i) => {
      const li = document.createElement("li"); const today = !!h.days[dayKey()], st = streakOf(h);
      li.className = "v-item" + (today ? " on" : "");
      li.innerHTML = '<i style="--i:' + i + '"></i><span></span><b></b><button class="del" aria-label="Delete">✕</button>';
      li.children[1].textContent = h.name;
      li.children[2].textContent = st ? (st >= 3 ? "🔥" : "") + st + "d" : "–";
      li.onclick = (e) => { if (e.target.classList.contains("del")) { removeItems("habits", (x) => x.id === h.id); renderLab(); return; }
        const r = checkHabit(h.name, !today); renderLab(); if (!today) toast(h.name + " ✓" + (r.streak > 1 ? " · " + r.streak + "-day streak" : "")); };
      leg.appendChild(li);
    });
    if (getHabits().length > 4) { const li = document.createElement("li"); li.className = "hint"; li.textContent = "+" + (getHabits().length - 4) + " more (rings show the first 4)"; leg.appendChild(li); }
  }
  // ---------- shop (Gumroad) ----------
  // The token is pasted once in the Shop tab and stays on this phone (never in the code).
  let GUMROAD_TOKEN = localStorage.getItem("gumroad_token") || "";
  const GUMROAD_DASH = "https://app.gumroad.com/dashboard";
  const usd = (cents) => "$" + (Math.round(cents) / 100).toFixed(cents % 100 ? 2 : 0);
  // Last numbers are kept on the phone so the Shop tab shows them instantly.
  let shopCache = loadJ("shop_cache", null); // { at, today, week, month, cal, allTime, last, products, days }
  const getShopGoal = () => Number(localStorage.getItem("shop_goal") || 0);

  async function gumroad(path) {
    let res;
    try {
      // The token goes in a header, never in the address: addresses end up in server logs.
      res = await fetch("https://api.gumroad.com/v2" + path, { headers: { Authorization: "Bearer " + GUMROAD_TOKEN }, referrerPolicy: "no-referrer", cache: "no-store" });
    } catch (_) {
      throw new Error(navigator.onLine ? "Your phone couldn't get an answer from Gumroad (network blocked). Your token was kept. Tap ↻ to try again."
                                       : "You're offline. Connect to the internet and tap ↻.");
    }
    let body = null;
    try { body = await res.json(); } catch (_) {}
    const said = (body && (body.message || body.error_description || body.error)) || "";
    const detail = " (Gumroad said: " + (said ? said.slice(0, 120) : "error " + res.status) + ")";
    if (res.status === 401) {
      forgetShop();
      throw new Error("That code isn't a working access token. Copy the long code that shows up after you tap Generate access token, not the Application ID or Secret." + detail);
    }
    if (res.status === 403 || (body && body.success === false && /not authorized|scope/i.test(said))) {
      forgetShop();
      throw new Error("That token isn't allowed to see sales. Make a new one on the same Gumroad page and paste it." + detail);
    }
    if (!res.ok || !body || body.success === false) throw new Error("Gumroad had a problem, so your token was kept. Tap ↻ to try again." + detail);
    return body;
  }

  function demoShop() {
    const now = Date.now();
    const days = [1, 0, 2, 1, 3, 0, 2].map((n, i) => ({ at: now - (6 - i) * 86400e3, n, cents: n * 700 }));
    return { at: now, today: { n: 2, cents: 1400 }, week: { n: 9, cents: 6300 }, month: { n: 31, cents: 21700 }, cal: { n: 19, cents: 13300 }, allTime: { n: 48, cents: 33600 }, days,
      last: { name: "2027 Planner", cents: 700, at: now - 42 * 60e3 }, products: [{ name: "2027 Planner", n: 48, cents: 33600 }] };
  }

  async function loadShop(force) {
    if (DEMO) return (shopCache = demoShop());
    if (!GUMROAD_TOKEN) return null;
    if (!force && shopCache && Date.now() - shopCache.at < 5 * 60e3) return shopCache;
    const now = new Date();
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekStart = dayStart - 6 * 86400e3, monthStart = dayStart - 29 * 86400e3;
    const calStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime(); // 1st of this month (for the goal)
    const after = new Date(Math.min(monthStart, calStart) - 86400e3).toISOString().slice(0, 10);
    // Last 30 days of sales (10 per page; stop after 20 pages so it stays quick).
    const sales = [];
    let key = "";
    for (let i = 0; i < 20; i++) {
      const b = await gumroad("/sales?after=" + after + (key ? "&page_key=" + encodeURIComponent(key) : ""));
      sales.push(...(b.sales || []));
      if (!b.next_page_key) break;
      key = b.next_page_key;
    }
    const sum = (from) => sales.reduce((a, s) => {
      const t = Date.parse(s.created_at);
      if (s.refunded || !(t >= from)) return a;
      return { n: a.n + 1, cents: a.cents + (Number(s.price) || 0) };
    }, { n: 0, cents: 0 });
    const prods = await gumroad("/products");
    const products = (prods.products || []).map((p) => ({ name: p.name, n: Number(p.sales_count) || 0, cents: Number(p.sales_usd_cents) || 0 }));
    const allTime = products.reduce((a, p) => ({ n: a.n + p.n, cents: a.cents + p.cents }), { n: 0, cents: 0 });
    const lastSale = sales.filter((s) => !s.refunded).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    // One bar per day for the last 7 days (oldest first).
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i).getTime();
      const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i + 1).getTime();
      const v = sales.reduce((a, s) => { const t = Date.parse(s.created_at); return s.refunded || t < from || t >= to ? a : { n: a.n + 1, cents: a.cents + (Number(s.price) || 0) }; }, { n: 0, cents: 0 });
      days.push({ at: from, n: v.n, cents: v.cents });
    }
    shopCache = {
      at: Date.now(), today: sum(dayStart), week: sum(weekStart), month: sum(monthStart), cal: sum(calStart), allTime, products, days,
      last: lastSale ? { name: lastSale.product_name, cents: Number(lastSale.price) || 0, at: Date.parse(lastSale.created_at) } : null,
    };
    localStorage.setItem("shop_cache", JSON.stringify(shopCache));
    return shopCache;
  }

  function saleAgo(t) {
    const m = Math.round((Date.now() - t) / 60e3);
    if (m < 60) return m <= 1 ? "just now" : m + " minutes ago";
    const h = Math.round(m / 60);
    if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
    const d = Math.round(h / 24);
    return d + (d === 1 ? " day ago" : " days ago");
  }

  function showShopKeyForm(box) {
    box.insertAdjacentHTML("beforeend",
      '<form class="text-form" id="shop-key-form">' +
        '<input id="shop-key-input" type="text" placeholder="Paste Gumroad token here" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">' +
        '<button type="submit" aria-label="Save">✓</button>' +
      '</form>' +
      '<ol class="shop-steps">' +
        '<li>Open Gumroad and go to <b>Settings</b>.</li>' +
        '<li>Tap <b>Advanced</b>, then <b>Applications</b>.</li>' +
        '<li>Create an app (any name, like "Jarvis"). Redirect URI can be <b>http://127.0.0.1</b>.</li>' +
        '<li>Tap <b>Edit</b> on your app, then <b>Generate access token</b>.</li>' +
        '<li>Copy the code in the <b>Access token</b> box. ⚠️ Not the Application ID or Application Secret.</li>' +
        '<li>Paste it in the box above and tap ✓.</li>' +
      '</ol><p class="shop-note">It stays only on this phone. Never share it with anyone.</p>');
    $("shop-key-form").onsubmit = (e) => {
      e.preventDefault();
      // Clean up what was pasted: spaces, line breaks, quotes, or a leading "Bearer".
      const key = $("shop-key-input").value.replace(/["'`]/g, "").trim().replace(/^bearer\s+/i, "").replace(/\s/g, "");
      if (!key) return;
      forgetShop();
      localStorage.setItem("gumroad_token", key);
      GUMROAD_TOKEN = key;
      renderShop(true);
    };
  }

  function renderShopProducts() {
    const products = window.SHOP_PRODUCTS || [];
    $("shop-products").innerHTML = products.length ? products.map((p) => {
      const links = [p.gumroad && '<a href="' + esc(p.gumroad) + '" target="_blank" rel="noopener">Gumroad ↗</a>', p.etsy && '<a href="' + esc(p.etsy) + '" target="_blank" rel="noopener">Etsy ↗</a>'].filter(Boolean);
      return '<div class="shop-prod">' +
        (p.cover ? '<img src="' + esc(p.cover) + '" alt="" class="shop-cover" loading="lazy" width="72" height="93">' : "") +
        '<div><b>' + esc(p.short || p.name) + '</b><span class="shop-price">$' + esc(p.price) + '</span>' +
        (links.length ? '<span class="shop-links">' + links.join(" · ") + '</span>' : '<small>No shop link yet (add it in shop.js)</small>') +
        (p.pages || p.listing ? '<span class="shop-prod-btns">' +
          (p.pages ? '<a class="shop-btn ghost" href="' + esc(p.pages) + '" target="_blank" rel="noopener">See all pages ↗</a>' : "") +
          (p.listing ? '<button class="shop-btn ghost" data-listing="' + esc(p.listing) + '">📋 Copy listing</button>' : "") + '</span>' : "") +
        '</div></div>';
    }).join("") : '<p class="hint">No products yet. Add them in shop.js.</p>';
    // Copies the listing text (title, description, tags) so you can paste it into Gumroad or Etsy.
    $("shop-products").querySelectorAll("[data-listing]").forEach((b) => {
      b.onclick = async () => {
        try {
          const text = await (await fetch(b.dataset.listing, { cache: "no-store" })).text();
          await navigator.clipboard.writeText(text);
          b.textContent = "✓ Copied"; toast("Listing copied. Paste it into Gumroad or Etsy.");
        } catch (_) { toast("Couldn't copy. Open shop/ in the repo instead."); }
        setTimeout(() => { b.textContent = "📋 Copy listing"; }, 2500);
      };
    });
  }

  function renderShopStores(state, err) {
    const st = window.SHOP_STORES || {};
    const dot = (on) => '<i class="shop-dot ' + (on ? "on" : "") + '"></i>';
    const gStatus = state === "ok" ? "Connected · sales show above" : state === "nokey" ? (err ? esc(err) : "Not connected yet · follow the 6 steps below") : state === "err" ? esc(err) : "Checking…";
    $("shop-stores").innerHTML =
      '<div class="shop-store" id="shop-gumroad">' +
        '<p class="shop-store-h">' + dot(state === "ok") + '<b>Gumroad</b></p>' +
        '<p class="shop-store-s">' + gStatus + '</p>' +
        '<div class="shop-store-links">' +
          '<a class="shop-btn" href="' + GUMROAD_DASH + '" target="_blank" rel="noopener">Dashboard ↗</a>' +
          (st.gumroad ? '<a class="shop-btn ghost" href="' + esc(st.gumroad) + '" target="_blank" rel="noopener">My shop page ↗</a>' : "") +
          (state === "ok" && !DEMO ? '<button id="shop-forget" class="shop-btn ghost">Disconnect</button>' : "") +
        '</div>' +
      '</div>' +
      '<div class="shop-store">' +
        '<p class="shop-store-h">' + dot(false) + '<b>Etsy</b></p>' +
        '<p class="shop-store-s">' + (st.etsy ? "Shop link saved. Live Etsy sales are coming in a later update." : "Not set up yet. When your Etsy shop is open, paste its link into shop.js.") + '</p>' +
        '<div class="shop-store-links">' +
          '<a class="shop-btn" href="https://www.etsy.com/your/shops/me/dashboard" target="_blank" rel="noopener">Shop Manager ↗</a>' +
          (st.etsy ? '<a class="shop-btn ghost" href="' + esc(st.etsy) + '" target="_blank" rel="noopener">My shop page ↗</a>' : "") +
        '</div>' +
      '</div>';
    if (state === "nokey") showShopKeyForm($("shop-gumroad"));
    const f = $("shop-forget");
    if (f) f.onclick = () => { forgetShop(); renderShop(); };
  }

  let shopWired = false;
  const plural = (v) => v.n + (v.n === 1 ? " sale" : " sales");
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  function forgetShop() {
    ["gumroad_token", "shop_cache", "shop_seen_n"].forEach((k) => localStorage.removeItem(k));
    GUMROAD_TOKEN = ""; shopCache = null;
  }

  // Seven bars, one per day. Tallest bar = best day.
  function shopChart(days) {
    if (!days || !days.length) return "";
    const max = Math.max(1, ...days.map((d) => d.cents));
    const total = days.reduce((a, d) => a + d.cents, 0);
    return '<div class="shop-chart-box"><p class="shop-chart-h">Last 7 days, day by day</p><div class="shop-chart">' + days.map((d, i) => {
      const h = d.cents ? Math.max(8, Math.round((d.cents / max) * 100)) : 3;
      const label = i === days.length - 1 ? "Today" : new Date(d.at).toLocaleDateString([], { weekday: "short" });
      return '<div class="shop-bar' + (i === days.length - 1 ? " now" : "") + '" title="' + esc(label + ": " + usd(d.cents) + ", " + plural(d)) + '">' +
        '<em>' + (d.cents ? usd(d.cents) : "") + '</em><i style="height:' + h + '%"></i><span>' + esc(label) + '</span></div>';
    }).join("") + '</div>' + (total ? "" : '<p class="shop-note">No sales this week yet. Bars grow when you sell.</p>') + '</div>';
  }

  // Monthly goal: a progress bar for this calendar month.
  function shopGoal(s) {
    const goal = getShopGoal();
    const month = new Date().toLocaleDateString([], { month: "long" });
    if (!goal) return '<div class="shop-goal"><p class="shop-goal-h">🎯 Monthly goal</p><p class="shop-note">Pick a money goal for ' + esc(month) + ' and watch the bar fill up.</p>' +
      '<button class="shop-btn" id="shop-goal-set">Set a goal</button></div>';
    const madeCents = s && s.cal ? s.cal.cents : 0, made = madeCents / 100;
    const pct = Math.min(100, Math.round((made / goal) * 100));
    const left = Math.max(0, goal - made);
    const price = ((window.SHOP_PRODUCTS || [])[0] || {}).price || 0;
    const toGo = left && price ? " That's about " + Math.ceil(left / price) + " more planner" + (Math.ceil(left / price) === 1 ? "" : "s") + "." : "";
    return '<div class="shop-goal"><p class="shop-goal-h">🎯 ' + esc(month) + ' goal: <b>$' + goal + '</b></p>' +
      '<div class="shop-goal-bar"><i style="width:' + pct + '%"></i></div>' +
      '<p class="shop-goal-s">' + (left ? "<b>" + usd(madeCents) + "</b> made, " + usd(goal * 100 - madeCents) + " to go (" + pct + "%)." + toGo : "🎉 Goal reached! You made <b>" + usd(madeCents) + "</b>.") + '</p>' +
      '<button class="shop-btn ghost" id="shop-goal-set">Change goal</button></div>';
  }
  function wireGoal() {
    const b = $("shop-goal-set"); if (!b) return;
    b.onclick = () => {
      b.outerHTML = '<form class="text-form" id="shop-goal-form"><input id="shop-goal-input" type="number" inputmode="numeric" min="0" step="1" placeholder="Goal in dollars, e.g. 100" value="' + (getShopGoal() || "") + '"><button type="submit" aria-label="Save">✓</button></form>' +
        '<p class="shop-note">Type 0 to remove the goal.</p>';
      $("shop-goal-input").focus();
      $("shop-goal-form").onsubmit = (e) => {
        e.preventDefault();
        const v = Math.max(0, Math.round(Number($("shop-goal-input").value) || 0));
        if (v) localStorage.setItem("shop_goal", String(v)); else localStorage.removeItem("shop_goal");
        paintShop(shopCache);
      };
    };
  }

  function paintShop(s, note) {
    const summary = $("shop-summary"), stats = $("shop-stats");
    if (!s) { stats.innerHTML = shopGoal(null); wireGoal(); return; }
    const fresh = sameDay(s.at, Date.now());
    summary.innerHTML = !fresh ? "Here are your last numbers. Tap ↻ to update."
      : s.today.n ? "🎉 Today you made <b>" + usd(s.today.cents) + "</b> from " + plural(s.today) + "."
      : "No sales yet today. This week: <b>" + usd(s.week.cents) + "</b>.";
    const tile = (label, v) => '<div class="shop-tile' + (v.n ? " up" : "") + '"><small>' + label + '</small><b>' + usd(v.cents) + '</b><span>' + plural(v) + '</span></div>';
    const when = new Date(s.at).toLocaleString([], fresh ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" });
    stats.innerHTML = '<div class="shop-tiles">' + (fresh ? tile("Today", s.today) : "") + tile("Last 7 days", s.week) + tile("Last 30 days", s.month) + tile("All time", s.allTime) + '</div>' +
      shopChart(s.days) + shopGoal(s) +
      '<p class="shop-last">' + (s.last ? "🕒 Last sale: <b>" + esc(s.last.name) + "</b>, " + usd(s.last.cents) + ", " + saleAgo(s.last.at) + "." : "No sales in the last 30 days yet.") + '</p>' +
      '<p class="shop-note">' + (note ? esc(note) + " " : "") + "Money is before Gumroad's fees. Updated " + when + '.</p>';
    wireGoal();
  }

  async function renderShop(force) {
    if (!$("tab-shop")) return;
    if (!shopWired) {
      shopWired = true;
      $("shop-refresh").onclick = () => renderShop(true);
      $("shop-help-x").onclick = () => { localStorage.setItem("shop_help_seen", "1"); $("shop-help").hidden = true; };
    }
    $("shop-help").hidden = localStorage.getItem("shop_help_seen") === "1";
    renderShopProducts();
    const summary = $("shop-summary"), stats = $("shop-stats");
    if (!DEMO && !GUMROAD_TOKEN) {
      summary.textContent = "Connect Gumroad below to see your sales here.";
      stats.innerHTML = "";
      renderShopStores("nokey");
      return;
    }
    // Show the last numbers straight away, then update them.
    if (shopCache && !DEMO) { paintShop(shopCache, "Updating…"); renderShopStores("ok"); }
    else { summary.textContent = "Checking your sales…"; renderShopStores("loading"); }
    try {
      const s = await loadShop(force);
      paintShop(s);
      noteSeenSales(s);
      renderShopStores("ok");
    } catch (e) {
      if (shopCache && GUMROAD_TOKEN) { paintShop(shopCache, "Couldn't update just now, so these are your last numbers."); renderShopStores("err", e.message); return; }
      summary.textContent = "I couldn't get your sales right now.";
      stats.innerHTML = "";
      renderShopStores(GUMROAD_TOKEN ? "err" : "nokey", e.message);
    }
  }

  // "New sale!" alert: compare the all-time sale count with the last one you saw.
  function noteSeenSales(s) {
    if (!s || DEMO) return 0;
    const prev = localStorage.getItem("shop_seen_n");
    localStorage.setItem("shop_seen_n", String(s.allTime.n));
    return prev === null ? 0 : Math.max(0, s.allTime.n - (Number(prev) || 0));
  }
  async function checkNewSales() {
    if (DEMO || !GUMROAD_TOKEN || document.hidden) return;
    let s;
    try { s = await loadShop(); } catch (_) { return; }
    const fresh = noteSeenSales(s);
    if (!fresh) return;
    blip("done");
    const msg = fresh === 1 ? "New sale!" : fresh + " new sales!";
    const busy = $("holo") && !$("holo").hidden;
    if (currentTab === "shop" || busy) { if (currentTab === "shop") paintShop(s); toast("💰 " + msg + " Today: " + usd(s.today.cents)); return; }
    holo({ kicker: "SHOP · KA-CHING", img: ((window.SHOP_PRODUCTS || [])[0] || {}).cover || "", big: "💰 " + msg.toUpperCase(),
      sub: s.last ? s.last.name + " · " + usd(s.last.cents) : "", rows: [["TODAY", usd(s.today.cents) + " · " + s.today.n]], open: () => switchTab("shop"), openLabel: "SHOP", stay: 15000 });
  }

  async function answerShop(kind) {
    if (kind === "open") { switchTab("shop"); say(quip("Opening your shop.", ["Opening the shop. Let's see the empire.", "Your shop, as requested."])); return; }
    if (!DEMO && !GUMROAD_TOKEN) {
      switchTab("shop");
      say("I need your Gumroad access token first. Follow the steps in the Shop tab.");
      return;
    }
    let s;
    try { s = await loadShop(kind === "refresh"); } catch (e) { say(e.message); return; }
    noteSeenSales(s);
    const sales = (v) => v.n + (v.n === 1 ? " sale" : " sales");
    const spoken = kind === "last"
      ? (s.last ? "Your last sale was " + s.last.name + " for " + usd(s.last.cents) + ", " + saleAgo(s.last.at) + "." : "No sales in the last 30 days yet. Early days.")
      : "Today you've made " + sales(s.today) + " for " + usd(s.today.cents) + ". This week, " + sales(s.week) + " for " + usd(s.week.cents) + ". All time, " + usd(s.allTime.cents) + "." +
        (s.today.n ? quip("", ["", " The planner empire grows.", " Splendid work."]) : "");
    say(spoken);
    if (currentTab === "jarvis") holo({ kicker: "SHOP · GUMROAD", img: ((window.SHOP_PRODUCTS || [])[0] || {}).cover || "", big: usd(s.today.cents) + " TODAY", sub: sales(s.today),
      rows: [["7 DAYS", usd(s.week.cents) + " · " + s.week.n], ["30 DAYS", usd(s.month.cents) + " · " + s.month.n], ["ALL TIME", usd(s.allTime.cents) + " · " + s.allTime.n]]
        .concat(s.last ? [["LAST SALE", saleAgo(s.last.at)]] : []),
      open: () => switchTab("shop"), openLabel: "SHOP" });
  }

  // ---------- Subscriptions (saved only on this phone) ----------
  // Each one: { id, name, cents, cycle, date, kind, off }. `date` is any one renewal day
  // (YYYY-MM-DD or ""); later renewals are worked out from it. `off` = the day it was cancelled.
  // `notes` (optional) = [{ id, t, at }], oldest first.
  const SUB_CYCLES = { week: ["week", "Every week"], month: ["month", "Every month"], quarter: ["3 months", "Every 3 months"], year: ["year", "Every year"] };
  const SUB_KINDS = window.SUBS_KINDS || { other: "✨ Other" };
  const SUB_CATALOG = window.SUBS_CATALOG || [];
  const isDay = (d) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ""); if (!m || +m[1] < 2000) return false;
    return dayKey(new Date(+m[1], m[2] - 1, +m[3])) === d;
  };
  const demoDay = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dayKey(d); };
  // The preview (?demo) keeps its samples in memory, so it never touches your real list.
  let demoSubs = [
    { id: "d1", name: "Netflix", cents: 1799, cycle: "month", date: demoDay(1), kind: "video", off: "", notes: [{ id: "n1", t: "Shared with my sister", at: Date.now() }, { id: "n2", t: "Price went up, check the cheaper plan", at: Date.now() }] },
    { id: "d2", name: "Spotify", cents: 1199, cycle: "month", date: demoDay(6), kind: "music", off: "" },
    { id: "d3", name: "iCloud+", cents: 299, cycle: "month", date: demoDay(12), kind: "apps", off: "" },
    { id: "d4", name: "Amazon Prime", cents: 13900, cycle: "year", date: demoDay(74), kind: "shopping", off: "" },
    { id: "d5", name: "Gym", cents: 2500, cycle: "month", date: "", kind: "fitness", off: "" },
    { id: "d6", name: "Hulu", cents: 999, cycle: "month", date: "", kind: "video", off: demoDay(-20) },
  ];
  function getSubs() {
    const S = DEMO ? demoSubs : loadJ("subs", []);
    return (Array.isArray(S) ? S : []).filter((s) => s && s.id && s.name && SUB_CYCLES[s.cycle] && Number.isFinite(s.cents));
  }
  function saveSubs(S) { if (DEMO) demoSubs = S; else saveJ("subs", S); }
  const activeSubs = () => getSubs().filter((s) => !s.off);
  const subMonthly = (s) => s.cycle === "week" ? s.cents * 52 / 12 : s.cycle === "quarter" ? s.cents / 3 : s.cycle === "year" ? s.cents / 12 : s.cents;
  const subUsd = (cents) => usd(Math.round(cents));
  // Next renewal on or after today. A plan that renews on the 31st uses the last day of shorter months.
  function subNext(s) {
    if (!isDay(s.date)) return "";
    const [y, m, d] = s.date.split("-").map(Number), behind = -daysUntil(s.date);
    if (behind <= 0) return s.date;
    if (s.cycle === "week") return dayKey(new Date(y, m - 1, d + Math.ceil(behind / 7) * 7));
    const step = s.cycle === "year" ? 12 : s.cycle === "quarter" ? 3 : 1;
    for (let k = step; ; k += step) {
      const last = new Date(y, m + k, 0).getDate();
      const key = dayKey(new Date(y, m - 1 + k, Math.min(d, last)));
      if (daysUntil(key) >= 0) return key;
    }
  }
  const subDay = (key) => { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }); };
  const subWhen = (n) => n === 0 ? "today" : n === 1 ? "tomorrow" : "in " + n + " days";
  // Active ones with a known date, soonest first.
  function subsComing(within) {
    return activeSubs().map((s) => ({ s, next: subNext(s) })).filter((x) => x.next)
      .map((x) => Object.assign(x, { n: daysUntil(x.next) })).filter((x) => within == null || x.n <= within).sort((a, b) => a.n - b.n);
  }
  const subKnown = (name) => SUB_CATALOG.find((c) => normalize(c.name) === normalize(name));
  function subCancelUrl(s) {
    const c = subKnown(s.name);
    return (c && c.manage) || "https://www.google.com/search?q=" + encodeURIComponent("how to cancel " + s.name + " subscription");
  }

  // One typed line, e.g. "Netflix 17.99 monthly Jan 5", into a subscription (null if there's no name or price).
  function parseSubLine(line) {
    let rest = line.replace(/^[\s\-•*]+/, "").trim(), name = "", date = "";
    const known = SUB_CATALOG.slice().sort((a, b) => b.name.length - a.name.length)
      .find((c) => rest.toLowerCase().startsWith(c.name.toLowerCase()) && !/^[a-z0-9]/i.test(rest.slice(c.name.length)));
    if (known) { name = known.name; rest = rest.slice(known.name.length); }
    const year = new Date().getFullYear();
    const setDay = (y, m, d) => { const k = y + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0"); if (isDay(k)) date = k; };
    rest = rest.replace(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/, (_, y, m, d) => { setDay(+y, +m, +d); return " "; });
    if (!date) rest = rest.replace(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/, (_, m, d, y) => { setDay(y ? (y.length === 2 ? 2000 + +y : +y) : year, +m, +d); return " "; });
    if (!date) rest = rest.replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?\b(?!\.\d)(?:,? (20\d{2})\b)?/i, (_, m, d, y) => {
      setDay(y ? +y : year, "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(m.toLowerCase()) / 3 + 1, +d); return " "; });
    let cycle = "month";
    rest = rest.replace(/(?:\/ ?|\b(?:per |an? |every )?)(3 months|quarterly|quarter|weekly|week|wk|yearly|annually|annual|year|yr|monthly|month|mo)\b/i, (_, w) => {
      cycle = /^(3|q)/i.test(w) ? "quarter" : /^w/i.test(w) ? "week" : /^(y|a)/i.test(w) ? "year" : "month"; return " "; });
    const price = rest.match(/\$ ?(\d[\d,]*(?:\.\d{1,2})?)/) || rest.match(/(?:^|\s)(\d[\d,]*\.\d{1,2})(?!\d)/) || rest.match(/.*(?:^|\s)(\d[\d,]*)(?=\s|,|$)/);
    if (!price) return null;
    const cents = Math.round(Number(price[1].replace(/,/g, "")) * 100);
    if (!name) {
      const at = rest.indexOf(price[1], price.index + price[0].length - price[1].length);
      name = (rest.slice(0, at) + " " + rest.slice(at + price[1].length)).replace(/\$/g, " ").replace(/\b(renews|due|on|usd)\b/gi, " ").replace(/\s+/g, " ").replace(/^[\s,:;\-–|]+|[\s,:;\-–|]+$/g, "");
    }
    if (!name || !(cents > 0)) return null;
    return { name: name.slice(0, 60), cents, cycle, date, kind: known ? known.kind : "other", off: "" };
  }

  let subsWired = false, subSeq = 0;
  const newSubId = () => "s" + Date.now().toString(36) + (subSeq++).toString(36);
  function closeSubForm() { $("subs-form-box").innerHTML = ""; $("subs-add").hidden = false; }
  function openSubForm(s) {
    const v = Object.assign({ id: "", name: "", cents: 0, cycle: "month", date: "", kind: "other" }, s);
    const opts = (o, sel) => Object.entries(o).map(([k, l]) => '<option value="' + k + '"' + (k === sel ? " selected" : "") + '>' + esc(Array.isArray(l) ? l[1] : l) + '</option>').join("");
    const box = $("subs-form-box");
    box.innerHTML = '<form class="subs-form shop-store">' +
      '<p class="shop-store-h"><b>' + (v.id ? "Edit " + esc(v.name) : "Add a subscription") + '</b></p>' +
      '<label class="wide">Name<input name="name" type="text" maxlength="60" required autocomplete="off" placeholder="e.g. Netflix" value="' + esc(v.name) + '"></label>' +
      '<label>Price ($)<input name="price" type="number" inputmode="decimal" min="0.01" max="99999" step="0.01" required placeholder="9.99" value="' + (v.cents ? (v.cents / 100).toFixed(2) : "") + '"></label>' +
      '<label>How often<select name="cycle">' + opts(SUB_CYCLES, v.cycle) + '</select></label>' +
      '<label>Next renewal<input name="date" type="date" min="2000-01-01" value="' + esc(subNext(v)) + '"></label>' +
      '<label>Type<select name="kind">' + opts(SUB_KINDS, v.kind) + '</select></label>' +
      '<p class="shop-note wide">Not sure of the date? Leave it empty and add it later.</p>' +
      '<div class="subs-btns wide"><button type="submit" class="shop-btn subs-main">Save</button><button type="button" class="shop-btn ghost" data-close>Close</button>' +
      (v.id ? '<button type="button" class="shop-btn ghost subs-del" data-del>Delete</button>' : "") + '</div></form>';
    $("subs-add").hidden = true;
    const f = box.firstChild;
    f.querySelector("[data-close]").onclick = closeSubForm;
    const del = f.querySelector("[data-del]");
    // Two taps to delete, so a stray tap can't.
    if (del) del.onclick = () => {
      if (!del.classList.contains("sure")) { del.classList.add("sure"); del.textContent = "Tap again to delete"; setTimeout(() => { del.classList.remove("sure"); del.textContent = "Delete"; }, 3000); return; }
      saveSubs(getSubs().filter((x) => x.id !== v.id)); closeSubForm(); renderSubs(); toast("Deleted " + v.name + ".");
    };
    f.onsubmit = (e) => {
      e.preventDefault();
      const el = f.elements, name = el.name.value.trim(), cents = Math.round(Number(el.price.value) * 100);
      if (!name || !(cents > 0)) { toast("Add a name and a price first."); return; }
      // If the date wasn't changed, keep the original so a "31st" plan doesn't slide to the 28th.
      const date = el.date.value === subNext(v) && el.cycle.value === v.cycle ? v.date : isDay(el.date.value) ? el.date.value : "";
      const rec = Object.assign({}, v, { id: v.id || newSubId(), name, cents, cycle: el.cycle.value, date, kind: el.kind.value, off: v.off || "" });
      const S = getSubs();
      saveSubs(v.id ? S.map((x) => x.id === v.id ? rec : x) : S.concat(rec));
      closeSubForm(); renderSubs(); toast("Saved " + name + ".");
    };
    box.scrollIntoView({ block: "center" });
    f.elements[v.name ? "price" : "name"].focus({ preventScroll: true });
  }

  // Bars: what each one costs per month, biggest first.
  function subsChart(S) {
    if (S.length < 2) return "";
    let rows = S.map((s) => [s.name, subMonthly(s)]).sort((a, b) => b[1] - a[1]);
    if (rows.length > 7) rows = rows.slice(0, 6).concat([[(rows.length - 6) + " others", rows.slice(6).reduce((t, r) => t + r[1], 0)]]);
    const max = Math.max(...rows.map((r) => r[1]));
    return '<div class="shop-chart-box"><p class="shop-chart-h">What each one costs per month</p>' + rows.map(([n, c]) =>
      '<div class="subs-bar" title="' + esc(n + ": " + subUsd(c) + " a month") + '"><span>' + esc(n) + '</span><i><u style="width:' + Math.max(2, c / max * 100).toFixed(1) + '%"></u></i><b>' + subUsd(c) + '</b></div>').join("") + '</div>';
  }
  const subNotes = (s) => (Array.isArray(s.notes) ? s.notes : []).filter((n) => n && n.id && n.t);
  function addSubNote(id, text) {
    const t = String(text || "").trim().slice(0, 300); if (!t) return false;
    saveSubs(getSubs().map((x) => x.id === id ? Object.assign({}, x, { notes: subNotes(x).concat({ id: newSubId(), t, at: Date.now() }) }) : x));
    return true;
  }
  // Notes sit right on the card, with a box that's always ready for the next one.
  function subNotesHtml(s) {
    const N = subNotes(s);
    return '<div class="subs-notes">' + (N.length ? '<ul>' + N.map((n) => '<li><span>' + esc(n.t) + (n.at ? '<small>' + esc(new Date(n.at).toLocaleDateString([], { month: "short", day: "numeric" })) + '</small>' : "") + '</span>' +
      '<button type="button" data-note-del="' + esc(n.id) + '" aria-label="Delete note">✕</button></li>').join("") + '</ul>' : "") +
      '<form data-note-form="' + esc(s.id) + '"><input type="text" maxlength="300" autocomplete="off" enterkeyhint="done" placeholder="📝 Add a note…" aria-label="Add a note to ' + esc(s.name) + '"><button type="submit" class="shop-btn" aria-label="Save note">+</button></form></div>';
  }
  function subCard(s) {
    const next = subNext(s), n = next ? daysUntil(next) : null, soon = n != null && n <= 3 && !s.off;
    const when = s.off ? "Cancelled" + (isDay(s.off) ? " " + esc(subDay(s.off)) : "") + ". Saves you " + subUsd(subMonthly(s)) + " a month."
      : next ? (soon ? "⏰ " : "") + "Renews <b>" + subWhen(n) + "</b> · " + esc(subDay(next)) : "No renewal date yet. Tap Edit to add it.";
    return '<div class="shop-store subs-card' + (soon ? " soon" : "") + (s.off ? " off" : "") + '">' +
      '<p class="shop-store-h"><span aria-hidden="true">' + esc((SUB_KINDS[s.kind] || SUB_KINDS.other).split(" ")[0]) + '</span><b>' + esc(s.name) + '</b><em>' + usd(s.cents) + '<small> / ' + SUB_CYCLES[s.cycle][0] + '</small></em></p>' +
      '<p class="shop-store-s">' + when + '</p><div class="subs-btns" data-id="' + esc(s.id) + '">' +
      '<button class="shop-btn ghost" data-act="edit">Edit</button>' +
      (s.off ? '<button class="shop-btn ghost" data-act="on">I have it again</button>'
        : '<a class="shop-btn ghost" href="' + esc(subCancelUrl(s)) + '" target="_blank" rel="noopener">How to cancel ↗</a><button class="shop-btn ghost" data-act="off">I cancelled it</button>') + '</div>' + subNotesHtml(s) + '</div>';
  }
  function renderSubs() {
    if (!$("tab-subs")) return;
    if (!subsWired) {
      subsWired = true;
      $("subs-add").onclick = () => openSubForm();
      $("subs-find").innerHTML = (window.SUBS_FIND || []).map((f) =>
        '<a class="subs-find" href="' + esc(f.url) + '" target="_blank" rel="noopener"><b>' + esc(f.name) + ' ↗</b><span>' + esc(f.why) + '</span></a>').join("");
      $("subs-quick").onclick = (e) => { const b = e.target.closest("[data-i]"); if (b) { const c = SUB_CATALOG[b.dataset.i]; openSubForm({ name: c.name, kind: c.kind }); } };
      $("tab-subs").addEventListener("submit", (e) => {
        const f = e.target.closest("[data-note-form]"); if (!f) return;
        e.preventDefault();
        const id = f.dataset.noteForm;
        if (!addSubNote(id, f.elements[0].value)) { f.elements[0].focus(); return; }
        renderSubs();
        // Keep the cursor in the same box, so you can type another straight away.
        const again = [...document.querySelectorAll("[data-note-form]")].find((x) => x.dataset.noteForm === id);
        if (again) again.elements[0].focus({ preventScroll: true });
      });
      $("tab-subs").addEventListener("click", (e) => {
        const nd = e.target.closest("[data-note-del]");
        if (nd) {
          // Two taps to delete, like the rest of the tab.
          if (!nd.classList.contains("sure")) { nd.classList.add("sure"); nd.textContent = "Delete?"; setTimeout(() => { nd.classList.remove("sure"); nd.textContent = "✕"; }, 3000); return; }
          const sid = nd.closest(".subs-notes").querySelector("form").dataset.noteForm;
          saveSubs(getSubs().map((x) => x.id === sid ? Object.assign({}, x, { notes: subNotes(x).filter((n) => n.id !== nd.dataset.noteDel) }) : x));
          renderSubs(); return;
        }
        const b = e.target.closest("[data-act]"); if (!b) return;
        const s = getSubs().find((x) => x.id === b.parentNode.dataset.id); if (!s) return;
        if (b.dataset.act === "edit") { openSubForm(s); return; }
        const off = b.dataset.act === "off";
        saveSubs(getSubs().map((x) => x.id === s.id ? Object.assign({}, x, { off: off ? dayKey() : "" }) : x));
        closeSubForm(); renderSubs();
        toast(off ? "Moved to Cancelled. Make sure you cancelled with " + s.name + " too." : s.name + " is back on your list.");
      });
      $("subs-paste-form").onsubmit = (e) => {
        e.preventDefault();
        const box = $("subs-paste"), have = new Set(activeSubs().map((s) => normalize(s.name))), add = [], left = [];
        let dupes = 0;
        for (const line of box.value.split("\n").filter((l) => l.trim())) {
          const s = parseSubLine(line);
          if (!s) { left.push(line); continue; }
          const k = normalize(s.name);
          if (have.has(k)) { dupes++; continue; }
          have.add(k); add.push(Object.assign({ id: newSubId() }, s));
        }
        if (add.length) saveSubs(getSubs().concat(add));
        box.value = left.join("\n");
        $("subs-paste-msg").textContent = "Added " + add.length + "." + (dupes ? " Skipped " + dupes + " already on your list." : "") + (left.length ? " The lines still in the box need a name and a price." : "");
        renderSubs();
      };
    }
    const S = activeSubs(), off = getSubs().filter((s) => s.off), coming = subsComing();
    const month = S.reduce((t, s) => t + subMonthly(s), 0), week = coming.filter((x) => x.n <= 7);
    $("subs-summary").innerHTML = !S.length ? "No subscriptions here yet. Tap <b>Add a subscription</b>, or tap ones you have further down."
      : "You pay about <b>" + subUsd(month) + "</b> a month for " + S.length + " subscription" + (S.length > 1 ? "s" : "") + ".";
    const tile = (label, big, small) => '<div class="shop-tile"><small>' + label + '</small><b>' + esc(big) + '</b><span>' + esc(small) + '</span></div>';
    $("subs-stats").innerHTML = !S.length ? "" : '<div class="shop-tiles">' +
      tile("Per year", subUsd(month * 12), "if nothing changes") +
      tile("Next 7 days", subUsd(week.reduce((t, x) => t + x.s.cents, 0)), week.length ? week.map((x) => x.s.name).join(", ") : "nothing renews") + '</div>' + subsChart(S);
    const undated = S.filter((s) => !subNext(s));
    $("subs-list").innerHTML = S.length ? '<h3 class="shop-h">📅 Renewing next</h3>' + coming.map((x) => subCard(x.s)).concat(undated.map(subCard)).join("") : "";
    $("subs-off").innerHTML = off.length ? '<h3 class="shop-h">✂️ Cancelled</h3>' + off.map(subCard).join("") : "";
    const have = new Set(S.map((s) => normalize(s.name)));
    $("subs-quick").innerHTML = SUB_CATALOG.map((c, i) => have.has(normalize(c.name)) ? "" : '<button class="chip" data-i="' + i + '">+ ' + esc(c.name) + '</button>').join("");
  }

  // "Add a note to Netflix: shared with my sister" -> { id, name, text }, or null if it isn't about a saved subscription.
  function subNoteCommand(raw) {
    const m = String(raw).trim().replace(/^(?:hey |ok |okay )?(?:jarvis|alfred)[,\s]+/i, "").match(/^(?:please )?(?:(?:add|make|take|put) )?(?:a |another )?note (?:to|for|on|about) (?:my |the )?(.+)$/i);
    if (!m) return null;
    const s = activeSubs().concat(getSubs().filter((x) => x.off)).sort((a, b) => b.name.length - a.name.length)
      .find((x) => m[1].toLowerCase().startsWith(x.name.toLowerCase()) && !/^[a-z0-9]/i.test(m[1].slice(x.name.length)));
    return s && { id: s.id, name: s.name, text: m[1].slice(s.name.length).replace(/^[\s:,;.\-–]+(?:(?:that|saying|says)\s+)?/i, "").replace(/^(?:subscription|sub)\b[\s:,]*/i, "") };
  }
  function answerSubNote(n) {
    if (!addSubNote(n.id, n.text)) { switchTab("subs"); say("What should the note say? Type it on the " + n.name + " card."); return; }
    if (currentTab === "subs") renderSubs();
    say("Noted on " + n.name + ": " + n.text + ".");
  }

  function answerSubs(kind) {
    const go = () => switchTab("subs");
    if (kind === "add") { go(); openSubForm(); say("Tell me about it here. Name and price are enough."); return; }
    if (kind === "open") { go(); say(quip("Opening your subscriptions.", ["Your subscriptions. Let's see who's been billing you."])); return; }
    const S = activeSubs();
    if (!S.length) { go(); say("I don't have any subscriptions yet. Add one here and I'll keep track."); return; }
    const coming = subsComing(), month = S.reduce((t, s) => t + subMonthly(s), 0);
    const line = (x) => x.s.name + " renews " + subWhen(x.n) + " for " + usd(x.s.cents) + ".";
    showOrGo({ kicker: "SUBSCRIPTIONS", big: subUsd(month) + " A MONTH", sub: S.length + " active", openLabel: "SUBS",
      rows: coming.slice(0, 5).map((x) => [x.s.name, usd(x.s.cents) + " · " + subWhen(x.n), x.n <= 3 ? "warn" : ""]) }, go);
    if (kind === "next") say(coming.length ? coming.slice(0, 3).map(line).join(" ") : "None of your subscriptions have a renewal date yet.");
    else say("You pay about " + subUsd(month) + " a month for " + S.length + " subscription" + (S.length > 1 ? "s" : "") + "." + (coming.length ? " " + line(coming[0]) : ""));
  }

  function renderLab() { renderV23Lab(); renderDaily(); renderVitals(); renderProtocols(); renderMissionLog(); renderFocus(); renderNotebook(); }

  // Focus timer (app must stay open, like the sleep timer)
  let focusMins = 25, focusTimer = null;
  function renderFocus() {
    const at = Number(localStorage.getItem("focus_at") || 0), total = Number(localStorage.getItem("focus_len") || focusMins);
    const arc = $("focus-arc"), tm = $("focus-time"), go = $("focus-go"); if (!arc) return;
    const C = 2 * Math.PI * 52;
    if (at && at > Date.now()) {
      const left = at - Date.now(), frac = left / (total * 60000);
      arc.setAttribute("stroke-dasharray", (C * frac).toFixed(1) + " " + C.toFixed(1));
      tm.textContent = String(Math.floor(left / 60000)).padStart(2, "0") + ":" + String(Math.floor(left / 1000) % 60).padStart(2, "0");
      go.textContent = "■ STOP"; document.body.classList.add("focusing");
    } else {
      arc.setAttribute("stroke-dasharray", C.toFixed(1) + " " + C.toFixed(1));
      tm.textContent = String(focusMins).padStart(2, "0") + ":00";
      go.textContent = "▶ ENGAGE"; document.body.classList.remove("focusing");
    }
  }
  function startFocus(mins) {
    focusMins = mins || focusMins;
    localStorage.setItem("focus_at", String(Date.now() + focusMins * 60000));
    localStorage.setItem("focus_len", String(focusMins));
    armFocus();
  }
  function stopFocus(done, quiet) {
    const len = Number(localStorage.getItem("focus_len") || 0), at = Number(localStorage.getItem("focus_at") || 0);
    localStorage.removeItem("focus_at"); clearInterval(focusTimer);
    const spent = done ? len : Math.max(0, Math.round((len * 60000 - (at - Date.now())) / 60000));
    if (spent > 0) logDay((d) => { d.focus = (d.focus || 0) + spent; });
    renderFocus();
    if (done) { if (!quiet) blip("done"); (quiet ? showQuietly : say)(quip("Focus session complete.", ["Focus session complete. " + len + " minutes of pure productivity. I'm almost proud.", "Time's up. Excellent work. Do stretch something."])); }
  }
  function armFocus() {
    clearInterval(focusTimer);
    renderFocus();
    const at = Number(localStorage.getItem("focus_at") || 0);
    if (!at) return;
    if (at <= Date.now()) { stopFocus(true, true); return; } // finished while the app was closed
    focusTimer = setInterval(() => {
      const late = Date.now() - Number(localStorage.getItem("focus_at") || 0);
      if (late >= 0) stopFocus(true, late > 5000); // long overdue = it ended while the app was in the background
      else renderFocus();
    }, 1000);
  }
  function initLab() {
    document.querySelectorAll("[data-focus]").forEach((b) => { b.onclick = () => { focusMins = +b.dataset.focus; document.querySelectorAll("[data-focus]").forEach((x) => x.classList.toggle("on", x === b)); renderFocus(); }; });
    $("focus-go").onclick = () => { if (Number(localStorage.getItem("focus_at") || 0) > Date.now()) stopFocus(false); else { startFocus(); toast("Focus engaged. Keep the app open."); } };
    $("habit-form").onsubmit = (e) => { e.preventDefault(); const v = $("habit-input").value.trim(); if (!v) return; addHabit(v.charAt(0).toUpperCase() + v.slice(1)); $("habit-input").value = ""; renderLab(); };
    $("lab-week").onclick = weeklyReport;
    armFocus();
  }
  function weeklyReport() {
    const L = loadJ("mission_log", {});
    let rp = 0, todos = 0, focus = 0, cmds = 0, best = null; const habitDays = {}, music = {};
    for (let i = 0; i < 7; i++) {
      const d = new Date(); d.setDate(d.getDate() - i); const e = L[dayKey(d)]; if (!e) continue;
      rp += e.rp || 0; todos += e.todos || 0; focus += e.focus || 0; cmds += e.cmds || 0;
      (e.habits || []).forEach((h) => { habitDays[h] = (habitDays[h] || 0) + 1; });
      (e.music || []).forEach((m) => { music[m] = (music[m] || 0) + 1; });
      const score = (e.habits || []).length * 2 + (e.todos || 0) + (e.focus || 0) / 15 + Math.max(0, e.rp || 0) / 50;
      if (!best || score > best.s) best = { s: score, d };
    }
    const topH = Object.entries(habitDays).sort((a, b) => b[1] - a[1])[0];
    const topM = Object.entries(music).sort((a, b) => b[1] - a[1])[0];
    const rows = [["RP GAINED", (rp > 0 ? "+" : "") + rp, rp > 0 ? "ok" : rp < 0 ? "bad" : ""], ["TO-DOS DONE", String(todos)], ["FOCUS TIME", focus + " min"], ["COMMANDS", String(cmds)]];
    if (topH) rows.push(["TOP HABIT", topH[0] + " · " + topH[1] + "/7 days", "ok"]);
    if (topM) rows.push(["MOST PLAYED", topM[0]]);
    if (best && best.s > 0) rows.push(["BEST DAY", best.d.toLocaleDateString([], { weekday: "long" })]);
    holo({ kicker: "WEEKLY REPORT", big: "LAST 7 DAYS", rows, stay: 20000 });
    say(cmds ? quip("Here's your week.", ["Your week in review. " + (rp ? (rp > 0 ? "Up " : "Down ") + Math.abs(rp) + " RP. " : "") + (topH ? topH[0] + " was your most consistent habit. " : "") + "Not bad at all.", "Weekly report ready. I've seen worse. I've also seen better, but let's focus on the positives."])
      : "Not much to report yet. Give me a week and I'll have opinions.");
  }

  // ---------- Apex map timeline + favourite maps ----------
  function favMaps() { return loadJ("fav_maps", []); }
  function toggleFav(map) { let f = favMaps(); f = f.includes(map) ? f.filter((x) => x !== map) : f.concat(map); saveJ("fav_maps", f); renderApex(); }
  const hhmm = (sec) => sec ? new Date(sec * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  function renderTimeline() {
    const box = $("map-timeline"); if (!box || !apexData) return;
    const fav = favMaps();
    box.innerHTML = "";
    for (const mode of APEX_MODES) {
      const m = apexData[mode.key]; if (!m || !m.current || !m.current.map) continue;
      const row = document.createElement("div"); row.className = "tl-row";
      const lbl = mode.key === "ltm" && m.current.eventName ? m.current.eventName.toUpperCase() : mode.label;
      const seg = (x, now) => x && x.map ? '<button class="tl-seg' + (now ? " now" : "") + (fav.includes(x.map) ? " fav" : "") + '" data-map="' + esc(x.map) + '"><b>' + (fav.includes(x.map) ? "★ " : "☆ ") + esc(x.map) + '</b><small>' + (now ? "NOW → " + hhmm(x.end) : hhmm(x.start) + (x.end ? " → " + hhmm(x.end) : "")) + '</small></button>' : "";
      row.innerHTML = '<span class="tl-mode ' + mode.cls + '">' + esc(lbl) + '</span><div class="tl-track">' + seg(m.current, true) + seg(m.next, false) + '</div>';
      box.appendChild(row);
    }
    box.querySelectorAll("[data-map]").forEach((b) => { b.onclick = () => toggleFav(b.dataset.map); });
  }
  function favHeadsUp() {
    if (!apexData) return [];
    const fav = favMaps(), out = [];
    for (const mode of APEX_MODES) {
      const m = apexData[mode.key]; if (!m) continue;
      const lbl = mode.key === "ranked" ? "Ranked" : mode.key === "ltm" ? "Mixtape" : "Pubs";
      if (m.current && fav.includes(m.current.map)) out.push(["★", lbl + ": " + m.current.map + " is up", "now", "blue"]);
      else if (m.next && fav.includes(m.next.map)) out.push(["★", lbl + ": " + m.next.map + " next", hhmm(m.next.start), ""]);
    }
    return out;
  }

  // ---------- Jarvis as a character: moods, speaking first, notebook ----------
  function staleTodos() {
    return getLists().todo.filter((t) => !t.done && Date.now() - (parseInt(t.id, 10) || Date.now()) > 3 * 86400e3).length;
  }
  function computeMood() {
    const h = new Date().getHours();
    const H = getHabits(), best = H.reduce((m, x) => Math.max(m, streakOf(x)), 0);
    const allDone = H.length && H.every((x) => x.days[dayKey()]);
    const day = loadJ("mission_log", {})[dayKey()] || {};
    const stale = staleTodos();
    if (h >= 1 && h < 5) return { key: "late", sys: "IT'S LATE. JUST SAYING.", line: quip("It's very late.", ["It's past " + (h % 12 || 12) + " AM. I don't sleep, but you should.", "Burning the midnight oil again, I see."]) };
    if (allDone || best >= 5 || (day.rp || 0) >= 100) return { key: "proud", sys: "MORALE: EXCELLENT",
      line: quip("You're doing well.", [allDone ? "Every habit done today. I'm almost emotional." : best >= 5 ? "A " + best + "-day streak. Rather impressive, " + userName() + "." : "Up " + day.rp + " RP today. Do carry on."]) };
    if (stale >= 3 || (day.rp || 0) <= -75) return { key: "concern", sys: "MILD CONCERN DETECTED",
      line: quip("A few things need attention.", [stale >= 3 ? stale + " to-dos have been gathering dust for days. Just an observation." : "Down " + Math.abs(day.rp) + " RP today. Perhaps a short break?"]) };
    return { key: "calm", sys: null, line: "" };
  }
  function applyMood() {
    const m = computeMood();
    document.body.classList.remove("mood-proud", "mood-concern", "mood-late");
    if (m.key !== "calm") document.body.classList.add("mood-" + m.key);
    const el = $("mood-line"); if (el) { el.textContent = m.line; el.hidden = !m.line; }
    if (m.sys) { const sl = $("sys-text"); if (sl) sl.textContent = m.sys; }
    return m;
  }
  function morningBriefSpec() {
    const rows = [];
    if (wxData && wxData.current) rows.push(["WEATHER", Math.round(wxData.current.temperature_2m) + "° · " + wx(wxData.current.weather_code)[1] + (isWindy() ? " · windy" : ""), wxAlerts.length ? "bad" : isWindy() ? "warn" : ""]);
    for (const a of wxAlerts.slice(0, 1)) rows.push(["ALERT", a.event, "bad"]);
    const L = getLists();
    const due = L.remind.filter((r) => !r.done && r.when && new Date(r.when).getTime() <= Date.now() + 12 * 3600e3);
    for (const r of due.slice(0, 2)) rows.push(["REMINDER", r.text, "warn"]);
    const open = L.todo.filter((t) => !t.done).length;
    rows.push(["TO-DOS", open ? String(open) + " open" : "all clear", open ? "" : "ok"]);
    try { const Xx = xpState(); rows.push(["LEVEL", levelOf(Xx.total) + " · " + rankName(levelOf(Xx.total)), ""]); } catch (_) {}
    try { const Dd = dailyState(); rows.push(["CHALLENGE", CHALLENGES[Dd.ch].t, "warn"]); rows.push(["CHORES", Dd.chores.map((x) => x.t).join(" · ")]); } catch (_) {}
    const H = getHabits(); if (H.length) rows.push(["HABITS", H.map((h) => h.name).slice(0, 3).join(", "), ""]);
    const pubs = apexData && apexData.ranked && apexData.ranked.current;
    if (pubs) rows.push(["RANKED MAP", pubs.map]);
    try { const qq = todayQuote(); if (qq[0].length <= 110) rows.push(["MARCUS", "“" + qq[0] + "”", ""]); } catch (_) {}
    if (shopCache && (DEMO || GUMROAD_TOKEN)) rows.push(["SHOP · 7 DAYS", usd(shopCache.week.cents) + " · " + plural(shopCache.week), shopCache.week.n ? "ok" : ""]);
    return rows;
  }
  // Jarvis speaks first: a morning briefing once per morning, a gentle nudge once per late night.
  async function speakFirst() {
    const h = new Date().getHours(), k = dayKey();
    const forced = DEMO && /^#first-(morning|night)$/.test(location.hash) ? location.hash.slice(7) : null;
    if (forced === "morning" || (!DEMO && h >= 5 && h < 11 && localStorage.getItem("first_morning") !== k)) {
      localStorage.setItem("first_morning", k);
      try { if (DEMO || getLoc()) await loadWeather(); } catch (_) {}
      try { if (apexReady() && !apexData) await loadApex(); } catch (_) {}
      let newSales = 0;
      try { if (DEMO || GUMROAD_TOKEN) newSales = noteSeenSales(await loadShop()); } catch (_) {}
      const rows = morningBriefSpec();
      if (newSales) rows.unshift(["💰 NEW SALES", "+" + newSales + " since last time", "ok"]);
      holo({ kicker: "MORNING BRIEFING · UNPROMPTED", big: greeting().toUpperCase() + ", " + userName().toUpperCase(), sub: quip("Here's your day.", ["I took the liberty of preparing your day.", "Before you ask, here's your day."]),
        rows, open: () => say(buildBriefing()), openText: "🔊 READ IT TO ME", stay: 25000 });
      return;
    }
    const lateKey = h < 5 ? (() => { const d = new Date(); d.setDate(d.getDate() - 1); return dayKey(d); })() : k;
    if (forced === "night" || (!DEMO && (h >= 23 || h < 4) && localStorage.getItem("first_night") !== lateKey)) {
      localStorage.setItem("first_night", lateKey);
      holo({ kicker: "UNPROMPTED · " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), big: "IT'S GETTING LATE",
        sub: quip("Want to wind down?", ["Not that I'm counting, but it's " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + ". Shall I wind things down?", "May I suggest the goodnight sequence? Purely in the interest of your morning."]),
        choices: [{ label: "Goodnight sequence", pick: () => run("goodnight jarvis") }, { label: "Sleep timer 30m", pick: () => run("stop the music in 30 minutes") },
                  { label: "Five more minutes", ghost: true, pick: () => toast(quip("Fine.", ["Five minutes. I'm counting.", "Very well. I'll pretend I didn't see the time."])) }], stay: 30000 });
    }
  }
  // Jarvis's notebook: what he's noticed about you, in his own words
  function notebook() {
    const log = loadJ("learn_log", []), out = [];
    const days = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
    const fmtH = (h) => (h % 12 || 12) + (h < 12 ? " AM" : " PM");
    const count = (arr, f) => { const c = {}; arr.forEach((e) => { const k = f(e); c[k] = (c[k] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1])[0]; };
    if (log.length >= 5) {
      const hr = count(log, (e) => e.h); out.push(["⏱", "Most active around " + fmtH(+hr[0]) + ".", +hr[0] >= 23 || +hr[0] < 4 ? "A creature of the night." : +hr[0] < 9 ? "An early riser. Admirable." : "Sensible hours. Mostly."]);
      const apex = log.filter((e) => /^(apex|mission|squad|gametime|apexrank)/.test(e.type) || /ranked/i.test(e.t));
      if (apex.length >= 3) { const d = count(apex, (e) => e.w); out.push(["▲", "Plays Apex most on " + days[+d[0]] + ".", "I've started clearing my schedule."]); }
      const skips = log.filter((e) => e.type === "next").length;
      if (skips >= 5) out.push(["⏭", "Skipped " + skips + " songs so far.", skips > 20 ? "Your playlists may need a word with you." : "Discerning taste, clearly."]);
      const habitLogs = log.filter((e) => e.type === "habit");
      if (habitLogs.length >= 3) { const hh = count(habitLogs, (e) => e.h); out.push(["🔥", "Logs habits around " + fmtH(+hh[0]) + ".", "Consistency suits you."]); }
    }
    const H = getHabits(); const bh = H.map((h) => ({ h, s: streakOf(h) })).sort((a, b) => b.s - a.s)[0];
    if (bh && bh.s >= 2) out.push(["★", "Best streak: " + bh.h.name + ", " + bh.s + " days.", bh.s >= 7 ? "Frankly heroic." : "Building nicely."]);
    const pc = loadJ("pl_counts", {}); const cache = loadJ("playlists_cache4", null); const pls = (cache && cache.items) || [];
    const fav = Object.entries(pc).sort((a, b) => b[1] - a[1])[0]; const favName = fav && (pls.find((p) => p.id === fav[0]) || {}).name;
    const ml = loadJ("mission_log", {}); const music = {}; Object.values(ml).forEach((d) => (d.music || []).forEach((m) => { music[m] = (music[m] || 0) + 1; }));
    const topM = favName || (Object.entries(music).sort((a, b) => b[1] - a[1])[0] || [])[0];
    if (topM) out.push(["♫", "Favourite playlist: " + topM + ".", "I could hum it, if I had a mouth."]);
    const focus = Object.values(ml).reduce((n, d) => n + (d.focus || 0), 0);
    if (focus) out.push(["◎", focus + " minutes of focus logged.", focus >= 120 ? "Impressive discipline." : "A promising start."]);
    const taught = Object.keys(getAliases()).length;
    if (taught) out.push(["✎", "Taught me " + taught + " new phrase" + (taught > 1 ? "s" : "") + ".", "An excellent teacher. Mostly patient."]);
    const stale = staleTodos(); if (stale) out.push(["☐", stale + " to-do" + (stale > 1 ? "s" : "") + " older than 3 days.", "I'm not nagging. I'm noticing."]);
    return out;
  }
  function renderNotebook() {
    const ul = $("notebook"); if (!ul) return;
    const N = notebook();
    ul.innerHTML = N.length ? "" : '<li class="hint">Still observing, ' + esc(userName()) + '. Give me a few days and I\'ll have opinions.</li>';
    for (const [ic, fact, quipTxt] of N) {
      const li = document.createElement("li");
      li.innerHTML = '<span class="nb-ic"></span><div><p class="nb-fact"></p><p class="nb-quip"></p></div>';
      li.children[0].textContent = ic; li.querySelector(".nb-fact").textContent = fact; li.querySelector(".nb-quip").textContent = witOn() ? quipTxt : "";
      ul.appendChild(li);
    }
  }

  // ---------- Apex patch notes from Steam (official news feed, free) ----------
  const STEAM_FEED = "https://store.steampowered.com/feeds/news/app/1172470/";
  const PATCH_RE = /patch|update|hotfix|notes|fixes|balance/i;
  let steamNews = loadJ("steam_cache", { at: 0, items: [] });
  async function loadSteamNews(force = false) {
    if (!force && steamNews.items.length && Date.now() - steamNews.at < 30 * 60 * 1000) return steamNews.items;
    if (DEMO) {
      const t = Date.now();
      steamNews = { at: t, items: [
        { title: "Apex Legends: Mid-Season Patch Notes", link: "#", at: t - 5 * 3600e3, desc: "Legend balance: Wraith tactical cooldown up to 30s. Weapons: Nemesis damage reduced. Ranked: entry cost adjusted for Diamond and up. Bug fixes for audio and matchmaking." },
        { title: "Hotfix: Server stability and crash fixes", link: "#", at: t - 3 * 86400e3, desc: "Fixed a crash when opening the inventory. Improved server stability in EU regions." },
        { title: "Holiday Event starts next week", link: "#", at: t - 6 * 86400e3, desc: "Limited-time mode, cosmetics and rewards." } ] };
      return steamNews.items;
    }
    try {
      const items = await fetchFeed(STEAM_FEED);
      steamNews = { at: Date.now(), items: items.slice(0, 10).map((it) => ({ title: it.title, link: it.link, at: it.at, desc: String(it.desc || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 400) })) };
      saveJ("steam_cache", steamNews);
    } catch (_) { /* keep cached */ }
    return steamNews.items;
  }
  const latestPatch = () => (steamNews.items || []).find((it) => PATCH_RE.test(it.title));
  function renderSteamNews() {
    const box = $("steam-box"); if (!box) return;
    const items = steamNews.items || [];
    if (!items.length) { box.innerHTML = '<p class="hint">Couldn\'t load Steam news right now. Tap ↻ to try again.</p>'; return; }
    box.innerHTML = items.slice(0, 5).map((it, i) => {
      const isPatch = PATCH_RE.test(it.title), fresh = Date.now() - it.at < 2 * 86400e3;
      return '<details class="patch' + (isPatch ? " is-patch" : "") + '"' + (i === 0 && isPatch ? " open" : "") + '><summary><span class="patch-tag">' + (isPatch ? "PATCH" : "NEWS") + '</span><b>' + esc(it.title) + '</b><small>' + (fresh ? "🆕 " : "") + esc(ago(it.at)) + '</small></summary>' +
        '<p>' + esc(it.desc || "") + '</p><a class="row-link" target="_blank" rel="noopener" href="' + esc(safeLink(it.link)) + '">Read full notes on Steam <span>↗</span></a></details>';
    }).join("");
  }
  async function answerPatch() {
    await loadSteamNews();
    const p = latestPatch();
    if (!p) { say("I couldn't find any recent patch notes on Steam."); return; }
    const fresh = Date.now() - p.at < 2 * 86400e3;
    const spec = { kicker: "STEAM · APEX PATCH NOTES", big: p.title, sub: ago(p.at) + (fresh ? " · NEW" : ""), rows: [["SUMMARY", (p.desc || "").split(/(?<=\.)\s/)[0].slice(0, 90)]], openText: "OPEN NOTES", stay: 20000 };
    showOrGo(Object.assign(spec, { open: () => { switchTab("apex"); switchApexPane("news"); } }), () => { switchTab("apex"); switchApexPane("news"); });
    say((fresh ? quip("New patch: ", ["Fresh patch notes, hot off Steam. ", "There's a new patch. "]) : "The latest patch was " + ago(p.at).replace(" ago", "") + " ago. ") + p.title + ".");
  }

  // ---------- RP tracker over time ----------
  const rpKey = (acct) => "rp_hist_" + (acct.uid ? "uid:" + acct.uid : acct.name.toLowerCase()) + "_" + acct.platform;
  function saveRpHist(acct, d) {
    const rp = d && d.global && d.global.rank && d.global.rank.rankScore;
    if (rp == null || !Number.isFinite(Number(rp))) return;
    const H = loadJ(rpKey(acct), {});
    H[dayKey()] = Number(rp);
    const ks = Object.keys(H).sort(); while (ks.length > 90) delete H[ks.shift()];
    saveJ(rpKey(acct), H);
  }
  function rpSeries(acct, days = 14) {
    const H = loadJ(rpKey(acct), {}), out = [];
    for (let i = days - 1; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); const k = dayKey(d); if (H[k] != null) out.push({ d, k, rp: H[k] }); }
    return out;
  }
  function rpChart(acct) {
    const S = rpSeries(acct,30);
    if (S.length < 2) return '<div class="rp-chart empty"><p class="lab-h">RP TRACKER <small>30 days</small></p><p class="hint">I\'ll draw your RP chart once I\'ve seen your stats on two different days.</p></div>';
    const W = 320, Hh = 120, pad = 22;
    const min = Math.min(...S.map((x) => x.rp)), max = Math.max(...S.map((x) => x.rp)), span = Math.max(1, max - min);
    const t0 = S[0].d.getTime(), t1 = S[S.length - 1].d.getTime(), tspan = Math.max(1, t1 - t0);
    const X = (x) => pad + ((x.d.getTime() - t0) / tspan) * (W - pad * 2), Y = (x) => Hh - pad - ((x.rp - min) / span) * (Hh - pad * 2);
    const pts = S.map((x) => X(x).toFixed(1) + "," + Y(x).toFixed(1)).join(" ");
    const area = "M" + X(S[0]).toFixed(1) + "," + (Hh - pad) + " L" + pts.replace(/ /g, " L") + " L" + X(S[S.length - 1]).toFixed(1) + "," + (Hh - pad) + " Z";
    const net = S[S.length - 1].rp - S[0].rp;
    let best = null; for (let i = 1; i < S.length; i++) { const g = S[i].rp - S[i - 1].rp; if (!best || g > best.g) best = { g, d: S[i].d }; }
    return '<div class="rp-chart"><p class="lab-h">RP TRACKER <small>30 days · ' + S.length + ' days seen</small></p>' +
      '<svg viewBox="0 0 ' + W + ' ' + Hh + '" class="rp-svg" aria-label="RP over time">' +
        '<line x1="' + pad + '" y1="' + (Hh - pad) + '" x2="' + (W - pad) + '" y2="' + (Hh - pad) + '" class="rp-axis"/>' +
        '<path d="' + area + '" class="rp-area"/><polyline points="' + pts + '" class="rp-line"/>' +
        S.map((x, i) => '<circle cx="' + X(x).toFixed(1) + '" cy="' + Y(x).toFixed(1) + '" r="' + (i === S.length - 1 ? 4 : 2.5) + '" class="rp-dot' + (i === S.length - 1 ? " last" : "") + '"/>').join("") +
        '<text x="' + pad + '" y="12" class="rp-lbl">' + num(max) + '</text><text x="' + pad + '" y="' + (Hh - 6) + '" class="rp-lbl">' + num(min) + '</text>' +
        '<text x="' + (W - pad) + '" y="' + (Hh - 6) + '" class="rp-lbl end">' + S[S.length - 1].d.toLocaleDateString([], { month: "short", day: "numeric" }) + '</text>' +
      '</svg>' +
      '<div class="stat-grid session"><div class="stat ' + (net > 0 ? "up" : net < 0 ? "down" : "") + '"><b>' + (net > 0 ? "+" : "") + num(net) + '</b><small>RP over period</small></div>' +
      '<div class="stat up"><b>' + (best && best.g > 0 ? "+" + num(best.g) : "—") + '</b><small>Best change' + (best && best.g > 0 ? " · " + best.d.toLocaleDateString([], { weekday: "short" }) : "") + '</small></div>' +
      '<div class="stat"><b>' + num(max) + '</b><small>Peak RP</small></div></div></div>';
  }
  async function answerRpTrend() {
    if (!apexReady()) { say("I need your Apex key first."); return; }
    const accts = getAccounts(); if (!accts.length) { say("Add your EA name in My stats first."); return; }
    const acct = accts[activeAcct] || accts[0];
    try { await fetchStats(acct); } catch (_) {}
    const S = rpSeries(acct, 7);
    if (S.length < 2) { say("I need a couple of days of data before I can show a trend. Check back tomorrow."); return; }
    const net = S[S.length - 1].rp - S[0].rp;
    showOrGo({ kicker: "RP TRACKER · " + acct.name.toUpperCase(), big: (net > 0 ? "+" : "") + net.toLocaleString() + " RP", sub: "over the last " + S.length + " days seen",
      rows: S.slice(-5).map((x) => [x.d.toLocaleDateString([], { weekday: "short" }).toUpperCase(), x.rp.toLocaleString()]), openLabel: "STATS" }, () => { switchTab("apex"); switchApexPane("stats"); });
    say(net > 0 ? quip("You're up " + net + " RP this week.", ["Up " + net + " RP this week. The climb continues.", "Plus " + net + " this week. Predator is trembling, surely."])
      : net < 0 ? quip("You're down " + Math.abs(net) + " RP this week.", ["Down " + Math.abs(net) + " this week. Every legend has a slump.", "Minus " + Math.abs(net) + ". Let's call it strategic repositioning."]) : "Dead level this week.");
  }

  // ---------- Big gaming news pings ----------
  const BIG_NEWS = /\b(announce[sd]?|reveal(s|ed)?|release date|launch(es|ed)?|delay(s|ed)?|shut(s|ting)? down|layoffs?|acquir(es|ed)|cancel(s|led|ed)?|trailer|free|game awards|switch 2|playstation|ps6|xbox|steam|gta|apex|respawn|ea\b)/i;
  function bigGamingNews() {
    return (news.gaming || []).filter((it) => Date.now() - it.at < 12 * 3600e3 && BIG_NEWS.test(it.title)).slice(0, 1)
      .map((it) => ({ id: "gn:" + it.link, tone: "news", title: "GAMING NEWS", sub: it.title, go: () => openLink(it.link) }));
  }

  // ---------- Daily challenge + quick chores ----------
  const CHALLENGES = [
    { ic: "🏆", t: "Win one ranked match", q: "One win. I believe in you. Mostly." },
    { ic: "💧", t: "Drink 4 glasses of water", q: "Hydration: the least glamorous superpower." },
    { ic: "🚶", t: "Take a 10-minute walk", q: "Fresh air. It's free, apparently." },
    { ic: "☑️", t: "Finish one to-do before 2 PM", q: "Just one. Pick the easiest. I won't tell." },
    { ic: "💪", t: "Do 20 push-ups (any time, any split)", q: "Five sets of four counts. I checked." },
    { ic: "🎯", t: "Get 5 kills with a legend you rarely play", q: "Broaden your horizons. Violently." },
    { ic: "📵", t: "No phone for 30 minutes before bed", q: "Yes, including me. I'll survive." },
    { ic: "🧘", t: "Stretch for 5 minutes", q: "Your back will send a thank-you note.", auto: null },
    { ic: "◎", t: "Do one 25-minute focus session", q: "I'll hold your calls.", auto: (d) => (d.focus || 0) >= 25 },
    { ic: "💬", t: "Message a friend you haven't talked to in a while", q: "They probably miss you. I would." },
    { ic: "🎧", t: "Play one game with your squad", q: "Teamwork. Revives optional." },
    { ic: "🧹", t: "Finish all 3 quick chores", q: "Small wins stack up.", auto: () => dailyState().chores.every((c) => c.done) },
    { ic: "🌙", t: "Be in bed before midnight", q: "Bold. Ambitious. Let's see." },
    { ic: "🔥", t: "Log every habit today", q: "A full set. Very satisfying.", auto: () => { const H = getHabits(); return H.length > 0 && H.every((h) => h.days[dayKey()]); } },
  ];
  const CHORES = ["Make your bed", "Wipe the kitchen counter", "Take out the trash", "Load or unload the dishwasher", "Put away 10 things",
    "Wipe the bathroom sink", "Water the plants", "Empty one bin", "Quick vacuum one room", "Clear off your desk", "Start a load of laundry",
    "Fold one basket of laundry", "Wipe the microwave", "Take dishes to the kitchen", "Wipe the mirror", "Sort the mail", "Throw out old food in the fridge",
    "Tidy the couch / cushions", "Sweep the kitchen floor", "Change one towel"];
  const CHORE_MIN = { "Quick vacuum one room": 5, "Start a load of laundry": 3, "Fold one basket of laundry": 5, "Sweep the kitchen floor": 4, "Throw out old food in the fridge": 4 };
  function seeded(n, salt) { let h = 2166136261; const k = dayKey() + salt; for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = Math.imul(h, 16777619); } return Math.abs(h) % n; }
  function chorePool() { return CHORES.concat(loadJ("my_chores", [])); }
  function dailyState() {
    let D = loadJ("daily", null);
    if (!D || D.date !== dayKey()) {
      const prev = D;
      const pool = chorePool(), picks = [];
      for (let i = 0; picks.length < 3 && i < 40; i++) { const c = pool[seeded(pool.length, "c" + i)]; if (!picks.includes(c)) picks.push(c); }
      let streak = loadJ("challenge_streak", 0);
      const y = new Date(); y.setDate(y.getDate() - 1);
      if (prev && (!prev.done || prev.date !== dayKey(y))) streak = 0; // missed it, or skipped a day
      saveJ("challenge_streak", streak);
      D = { date: dayKey(), ch: seeded(CHALLENGES.length, "ch"), done: false, swapped: 0, chores: picks.map((t) => ({ t, done: false })) };
      saveJ("daily", D);
    }
    return D;
  }
  function saveDaily(D) { saveJ("daily", D); }
  function challengeStreak() { return loadJ("challenge_streak", 0); }
  function completeChallenge() {
    const D = dailyState(); if (D.done) return false;
    D.done = true; saveDaily(D);
    saveJ("challenge_streak", challengeStreak() + 1);
    logDay((x) => { x.challenge = CHALLENGES[D.ch].t; });
    return true;
  }
  function checkAutoChallenge() {
    const D = dailyState(), c = CHALLENGES[D.ch];
    if (!D.done && c.auto && c.auto(loadJ("mission_log", {})[dayKey()] || {})) { completeChallenge(); toast("🎯 Challenge complete: " + c.t); }
  }
  function renderDaily() {
    const D = dailyState(), c = CHALLENGES[D.ch], st = challengeStreak();
    if (!$("ch-text")) return;
    $("ch-ic").textContent = D.done ? "✅" : c.ic;
    $("ch-text").textContent = c.t;
    $("ch-quip").textContent = D.done ? quip("Done.", ["Done. Splendid work.", "Challenge complete. I've made a note of it.", "Done and dusted."]) : witOn() ? c.q : "";
    $("ch-streak").textContent = st ? "🔥 " + st + "-day streak" : "new one every day";
    $("daily-card").classList.toggle("done", D.done);
    $("ch-done").textContent = D.done ? "↺ UNDO" : "✓ DONE";
    $("ch-swap").hidden = D.done || D.swapped >= 2;
    const ul = $("chore-list"); ul.innerHTML = "";
    D.chores.forEach((ch, i) => {
      const li = document.createElement("li"); li.className = "chore" + (ch.done ? " done" : "");
      li.innerHTML = '<button class="check" aria-label="Done">' + (ch.done ? "✓" : "") + '</button><span class="ct"></span><small></small><button class="swap" aria-label="Swap chore">↻</button>';
      li.querySelector(".ct").textContent = ch.t;
      li.querySelector("small").textContent = (CHORE_MIN[ch.t] || 2) + " min";
      li.querySelector(".check").onclick = () => { const D2 = dailyState(); D2.chores[i].done = !D2.chores[i].done; saveDaily(D2); if (D2.chores[i].done) { logDay((x) => { x.chores = (x.chores || 0) + 1; }); blip("done"); } checkAutoChallenge(); renderDaily();
        if (D2.chores.every((x) => x.done)) toast(quip("All chores done.", ["All three chores done. The house thanks you.", "Chores complete. Domestic excellence achieved."])); };
      li.querySelector(".swap").onclick = () => swapChore(i);
      if (ch.done) li.querySelector(".swap").hidden = true;
      ul.appendChild(li);
    });
  }
  function swapChore(i) {
    const D = dailyState(), pool = chorePool().filter((t) => !D.chores.some((c) => c.t === t));
    if (!pool.length) return;
    D.chores[i] = { t: pool[Math.floor(Math.random() * pool.length)], done: false }; saveDaily(D); renderDaily();
  }
  function initDaily() {
    $("ch-done").onclick = () => {
      const D = dailyState();
      if (D.done) { D.done = false; saveDaily(D); saveJ("challenge_streak", Math.max(0, challengeStreak() - 1)); renderDaily(); return; }
      completeChallenge(); blip("done"); renderDaily();
      toast(quip("Challenge done.", ["Challenge complete. Rather impressive.", "Done. I'll add it to your legend."]));
    };
    $("ch-swap").onclick = () => {
      const D = dailyState(); if (D.done || D.swapped >= 2) return;
      let n = D.ch; while (n === D.ch) n = Math.floor(Math.random() * CHALLENGES.length);
      D.ch = n; D.swapped++; saveDaily(D); renderDaily();
    };
    $("chore-form").onsubmit = (e) => {
      e.preventDefault(); const v = $("chore-input").value.trim(); if (!v) return;
      const mine = loadJ("my_chores", []); if (!mine.includes(v)) mine.push(v); saveJ("my_chores", mine.slice(-30));
      const D = dailyState(); if (D.chores.length < 5) D.chores.push({ t: v, done: false }); saveDaily(D);
      $("chore-input").value = ""; renderDaily(); toast("Added. It'll show up in future days too.");
    };
  }
  function answerChallenge() {
    const D = dailyState(), c = CHALLENGES[D.ch];
    const left = D.chores.filter((x) => !x.done);
    showOrGo({ kicker: "DAILY CHALLENGE", big: c.t.toUpperCase(), sub: D.done ? "COMPLETE ✓" : (witOn() ? c.q : ""), tone: D.done ? "" : "amber",
      rows: D.chores.map((x) => [x.done ? "✓ DONE" : "CHORE", x.t, x.done ? "ok" : ""]).concat([["STREAK", challengeStreak() + " days"]]), openText: "OPEN THE LAB" }, () => switchTab("lab"));
    say(D.done ? "You've already done today's challenge: " + c.t + ". " + (left.length ? left.length + " chore" + (left.length > 1 ? "s" : "") + " left." : "And all your chores. Show-off.")
      : "Today's challenge: " + c.t + ". " + (left.length ? "Plus " + left.length + " quick chore" + (left.length > 1 ? "s" : "") + ": " + left.map((x) => x.t.toLowerCase()).join(", ") + "." : ""));
  }
  function choreByWords(text) {
    const D = dailyState(); let best = null;
    D.chores.forEach((c, i) => { const sc = similarity(text, c.t) + (normalize(c.t).split(" ").filter((w) => w.length > 3 && normalize(text).includes(w)).length * 0.4); if (!best || sc > best.sc) best = { i, sc }; });
    return best && best.sc > 0.45 ? best.i : -1;
  }

  // ---------- Holographic panels (answers pop out of the orb) ----------
  let holoTimer = null;
  const BOOT_TIME = Date.now();
  // ======================================================================
  // v1.023: Rewards (XP, levels, badges), breathing, mood, countdowns,
  // Marcus Aurelius, privacy panel + backup. Everything stays on this phone.
  // ======================================================================
  // Original line-art icon set (24x24, drawn here; no outside images).
  const P = (d) => '<path d="' + d + '"/>';
  const C = (x, y, r) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '"/>';
  const ICONS = {
    spark: P("M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"),
    target: C(12, 12, 9) + C(12, 12, 5) + C(12, 12, 1.5),
    broom: P("M15 3l-3.5 8M7 12h9l2.5 9h-14zM9 16.5v4.5M13 16.5v4.5"),
    home: P("M3 11l9-7 9 7M5.5 9.5V20h13V9.5M10 20v-5.5h4V20"),
    flame: P("M12 3c.8 3.6 6 5.8 6 11a6 6 0 0 1-12 0c0-2.8 1.6-4.2 2.2-6.6 1.6 1 2.6 2.7 2.8 4.6 1.2-2 1.4-5.7 1-9z"),
    bolt: P("M13 2.5L4.5 13.5h6.5l-1 8 8.5-11h-6.5z"),
    shield: P("M12 3l8 3v6c0 4.8-3.4 7.9-8 9-4.6-1.1-8-4.2-8-9V6zM8.5 12l2.5 2.5 4.5-5"),
    chart: P("M4 20V12M9.3 20V8M14.6 20v-5M20 20V4M3 20.5h18"),
    rocket: P("M12 15l-3-3c1.4-4.7 4.9-7.9 10-9-1 5.1-4.3 8.6-7 12zM9 12H5.2l2-3.3h4.1M12 15v3.8l3.3-2v-4.1M7.2 16.8C6 18 5 20 5 20s2-1 3.2-2.2"),
    diamond: P("M3 9.5L7 4h10l4 5.5-9 11zM3 9.5h18M9.5 4L8 9.5l4 11 4-11L14.5 4"),
    crown: P("M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5zM5 19h14"),
    timer: C(12, 13.5, 7.5) + P("M12 9.5v4l2.8 1.8M9.5 2.5h5M12 2.5V6"),
    brain: P("M9.5 4.5A3 3 0 0 0 6.3 7a3 3 0 0 0-2.1 4.5 3.2 3.2 0 0 0 1.9 5A3 3 0 0 0 9.5 19.5V4.5zM14.5 4.5A3 3 0 0 1 17.7 7a3 3 0 0 1 2.1 4.5 3.2 3.2 0 0 1-1.9 5 3 3 0 0 1-3.4 3V4.5z"),
    check: '<rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/>' + P("M8 12.3l2.8 2.8L16.2 9"),
    dumbbell: P("M6.5 7v10M3.5 9.5v5M17.5 7v10M20.5 9.5v5M6.5 12h11"),
    wind: P("M3 8.5h10.5a2.7 2.7 0 1 0-2.7-2.7M3 12.5h15a2.7 2.7 0 1 1-2.7 2.7M3 16.5h7"),
    waves: C(12, 7.5, 3) + P("M3 14.5c3-2 6-2 9 0s6 2 9 0M3 19c3-2 6-2 9 0s6 2 9 0"),
    smile: C(12, 12, 9) + P("M8.5 14.3c2 2 5 2 7 0M9 9.8v.4M15 9.8v.4"),
    pillar: P("M4 8.5L12 4l8 4.5M5 8.5h14M7 8.5v9.5M12 8.5v9.5M17 8.5v9.5M4.5 20.5h15M5.5 18h13"),
    sunrise: P("M3 18.5h18M7 18.5a5 5 0 0 1 10 0M12 4v4M4.9 10.4l1.8 1.4M19.1 10.4l-1.8 1.4M6 21.5h12"),
    moon: P("M19.5 14.8A8 8 0 1 1 9.2 4.5a6.4 6.4 0 0 0 10.3 10.3z"),
    save: P("M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5M4.5 17v3.5h15V17"),
    restore: P("M12 20.5v-11M7.5 14L12 9.5l4.5 4.5M4.5 7V3.5h15V7"),
    star: P("M12 3.2l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 17.1 6.6 20l1.1-6.1-4.5-4.3 6.1-.8z"),
    lock: '<rect x="5" y="11" width="14" height="9.5" rx="2.2"/>' + P("M8.3 11V8a3.7 3.7 0 0 1 7.4 0v3"),
    list: P("M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.5M4.5 12h.5M4.5 17.5h.5"),
    medal: C(12, 15, 5.5) + P("M8 3l4 6.5L16 3M10.4 15l1.1 1.1 2.2-2.4"),
    gamepad: '<rect x="2.5" y="7" width="19" height="11" rx="5.5"/>' + P("M7.5 10.5v4M5.5 12.5h4M15.5 11.5v.5M18 13.5v.5"),
    gear: C(12, 12, 3.2) + P("M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"),
    key: C(8, 15.5, 4) + P("M10.9 12.6L20 3.5M16.5 7l2.8 2.8M14.2 9.3l2 2"),
    pin: P("M12 21s-6.5-6-6.5-11.5a6.5 6.5 0 0 1 13 0C18.5 15 12 21 12 21z") + C(12, 9.5, 2.3),
    folder: P("M3 6.5h6l2 2.2h10V19H3z"),
    hourglass: P("M6.5 3h11M6.5 21h11M8 3v2.5c0 3 4 4 4 6.5s-4 3.5-4 6.5V21M16 3v2.5c0 3-4 4-4 6.5s4 3.5 4 6.5V21"),
  };
  const icon = (n, cls) => '<svg class="ico ' + (cls || "") + '" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[n] || ICONS.spark) + '</svg>';
  const HEX_O = "32,3 57,17.5 57,46.5 32,61 7,46.5 7,17.5", HEX_I = "32,10 51,21 51,43 32,54 13,43 13,21";
  const medal = (ic, tier, locked) => '<svg class="medal t' + tier + (locked ? " locked" : "") + '" viewBox="0 0 64 64" aria-hidden="true">' +
    '<polygon class="m-out" points="' + HEX_O + '"/><polygon class="m-in" points="' + HEX_I + '"/>' +
    '<g class="m-ic" transform="translate(19 19) scale(1.083)">' + (ICONS[locked ? "lock" : ic] || ICONS.spark) + '</g></svg>';
  const faceSvg = (v) => '<svg class="face f' + v + '" viewBox="0 0 24 24" aria-hidden="true">' + C(12, 12, 9.5) +
    '<circle cx="8.8" cy="10" r="1.1" class="eye"/><circle cx="15.2" cy="10" r="1.1" class="eye"/>' +
    P("M7.6 15.6Q12 " + (15.6 + (v - 3) * 1.9).toFixed(1) + " 16.4 15.6") + '</svg>';
  const XP_GOAL = 100;
  const RANKS = [[1, "Initiate"], [3, "Apprentice"], [5, "Operator"], [8, "Specialist"], [12, "Commander"], [17, "Architect"], [23, "Legend"], [30, "Mythic"]];
  const levelOf = (t) => { let n = 1; while (t >= 50 * n * (n + 1)) n++; return n; };
  const levelFloor = (n) => 50 * (n - 1) * n;
  const rankName = (n) => { let r = RANKS[0][1]; for (const [l, nm] of RANKS) if (n >= l) r = nm; return r; };
  const atLeast = (k, n) => (X) => (X.c[k] || 0) >= n;
  const BADGES = [
    { id: "first", ic: "spark", t: 1, n: "First Spark", d: "Earn your first XP", test: (X) => X.total > 0 },
    { id: "ch1", ic: "target", t: 1, n: "Challenger", d: "Complete a daily challenge", test: atLeast("challenges", 1) },
    { id: "chore10", ic: "broom", t: 1, n: "Tidy Operator", d: "Finish 10 quick chores", test: atLeast("chores", 10) },
    { id: "chore50", ic: "broom", t: 2, n: "Clean Machine", d: "Finish 50 quick chores", test: atLeast("chores", 50) },
    { id: "chore200", ic: "home", t: 3, n: "Household Legend", d: "Finish 200 quick chores", test: atLeast("chores", 200) },
    { id: "streak3", ic: "flame", t: 1, n: "On Fire", d: "3-day challenge streak", test: () => challengeStreak() >= 3 },
    { id: "streak7", ic: "bolt", t: 2, n: "Unstoppable", d: "7-day challenge streak", test: () => challengeStreak() >= 7 },
    { id: "streak30", ic: "shield", t: 3, n: "Iron Will", d: "30-day challenge streak", test: () => challengeStreak() >= 30 },
    { id: "goal", ic: "chart", t: 1, n: "Goal Getter", d: "Hit your daily XP goal", test: atLeast("goals", 1) },
    { id: "goal10", ic: "rocket", t: 2, n: "Momentum", d: "Hit your daily XP goal 10 times", test: atLeast("goals", 10) },
    { id: "perfect", ic: "diamond", t: 2, n: "Perfect Day", d: "Challenge + all chores + a habit, same day", test: atLeast("perfect", 1) },
    { id: "perfect7", ic: "crown", t: 3, n: "Flawless Seven", d: "7 perfect days", test: atLeast("perfect", 7) },
    { id: "focus25", ic: "timer", t: 1, n: "Deep Focus", d: "Focus for 25 minutes", test: atLeast("focus", 25) },
    { id: "focus600", ic: "brain", t: 2, n: "Flow State", d: "10 hours of focus in total", test: atLeast("focus", 600) },
    { id: "todo25", ic: "check", t: 2, n: "List Slayer", d: "Tick off 25 to-dos", test: atLeast("todos", 25) },
    { id: "habit30", ic: "dumbbell", t: 2, n: "Habit Former", d: "Log habits 30 times", test: atLeast("habits", 30) },
    { id: "breath1", ic: "wind", t: 1, n: "Calm Mind", d: "Finish a breathing session", test: atLeast("breath", 1) },
    { id: "breath20", ic: "waves", t: 2, n: "Still Waters", d: "20 breathing sessions", test: atLeast("breath", 20) },
    { id: "mood7", ic: "smile", t: 1, n: "Self-Aware", d: "Check in your mood 7 times", test: atLeast("mood", 7) },
    { id: "stoic", ic: "pillar", t: 2, n: "Student of the Stoics", d: "Read Marcus Aurelius on 7 days", test: atLeast("quotes", 7) },
    { id: "early", ic: "sunrise", t: 1, n: "Early Bird", d: "Get something done before 8 AM", test: atLeast("early", 1) },
    { id: "night", ic: "moon", t: 1, n: "Night Owl", d: "Get something done after 11 PM", test: atLeast("night", 1) },
    { id: "backup", ic: "save", t: 1, n: "Safe Keeper", d: "Save your first backup", test: atLeast("backups", 1) },
    { id: "lvl5", ic: "star", t: 2, n: "Operator", d: "Reach level 5", test: (X) => levelOf(X.total) >= 5 },
    { id: "lvl10", ic: "star", t: 3, n: "Commander-in-Waiting", d: "Reach level 10", test: (X) => levelOf(X.total) >= 10 },
  ];
  function xpState() {
    const X = loadJ("xp", null) || {};
    X.total = Number(X.total) || 0; X.c = X.c || {}; X.b = X.b || {};
    if (!X.day || X.day.date !== dayKey()) X.day = { date: dayKey(), xp: 0 };
    return X;
  }
  // Add XP, then check daily goal, perfect day, badges and level-ups.
  function gainXP(pts, why, cnt) {
    const X = xpState();
    const before = levelOf(X.total);
    for (const k in (cnt || {})) X.c[k] = (X.c[k] || 0) + cnt[k];
    X.total += pts; X.day.xp += pts;
    try { const XH = loadJ("xp_hist", {}); XH[dayKey()] = X.day.xp; const ks = Object.keys(XH).sort(); while (ks.length > 60) delete XH[ks.shift()]; saveJ("xp_hist", XH); } catch (_) {}
    const h = new Date().getHours();
    if (h >= 4 && h < 8) X.c.early = 1;
    if (h >= 23 || h < 4) X.c.night = 1;
    const pops = [];
    if (!X.day.goal && X.day.xp >= XP_GOAL) { X.day.goal = 1; X.total += 25; X.c.goals = (X.c.goals || 0) + 1; pops.push({ kind: "goal" }); }
    try {
      const D = dailyState(), m = loadJ("mission_log", {})[dayKey()] || {};
      if (!X.day.perfect && D.done && D.chores.length && D.chores.every((c) => c.done) && (m.habits || []).length) {
        X.day.perfect = 1; X.total += 50; X.c.perfect = (X.c.perfect || 0) + 1; pops.push({ kind: "perfect" });
      }
    } catch (_) {}
    for (let pass = 0; pass < 2; pass++) for (const B of BADGES) if (!X.b[B.id] && B.test(X)) { X.b[B.id] = dayKey(); X.total += 40; pops.push({ kind: "badge", B }); }
    const after = levelOf(X.total);
    if (after > before) pops.push({ kind: "level", n: after });
    saveJ("xp", X);
    if (pts) { xpChip("+" + pts + " XP" + (why ? " · " + why : "")); blip("xp"); }
    pops.forEach((p, i) => setTimeout(() => rewardPop(p), 700 + i * 3400));
    renderRank();
  }
  // Called by logDay: turns today's activity into XP, with daily caps so ticking and unticking can't farm XP.
  function xpFromDay(b, a) {
    const X = xpState(), D = X.day;
    let pts = 0, why = "", n;
    const c = {};
    const up = (f) => Math.max(0, (Number(a[f]) || 0) - (Number(b[f]) || 0));
    const capped = (f, want, cap) => { const g = Math.min(want, Math.max(0, cap - (D[f] || 0))); D[f] = (D[f] || 0) + g; return g; };
    if ((n = capped("chores", up("chores"), 8))) { pts += n * 10; why = "chore"; c.chores = n; }
    if ((n = capped("todos", up("todos"), 20))) { pts += n * 5; why = "to-do"; c.todos = n; }
    if ((n = capped("focus", up("focus"), 240))) { pts += n; why = "focus"; c.focus = n; }
    const hb = Math.max(0, (a.habits || []).length - (b.habits || []).length);
    if ((n = capped("habits", hb, 10))) { pts += n * 15; why = "habit"; c.habits = n; }
    if (a.challenge && !b.challenge && !D.ch) { D.ch = 1; pts += 30 + Math.min(50, (challengeStreak() - 1) * 5); why = "challenge"; c.challenges = 1; }
    if (up("cmds") && !D.checkin) { D.checkin = 1; pts += 5; why = why || "daily check-in"; }
    saveJ("xp", X);
    if (pts) gainXP(pts, why, c);
  }
  // Small XP gains that don't come from the mission log (breathing, mood, quotes).
  function bonusXP(key, cap, pts, why, cnt) {
    const X = xpState();
    if ((X.day[key] || 0) >= cap) { if (cnt) { for (const k in cnt) X.c[k] = (X.c[k] || 0) + cnt[k]; saveJ("xp", X); renderRank(); } return; }
    X.day[key] = (X.day[key] || 0) + 1; saveJ("xp", X);
    gainXP(pts, why, cnt);
  }
  let chipTimer = null;
  function xpChip(text) {
    let el = $("xp-chip");
    if (!el) { el = document.createElement("div"); el.id = "xp-chip"; el.className = "xp-chip"; document.body.appendChild(el); }
    el.textContent = text;
    el.classList.remove("show"); void el.offsetWidth; el.classList.add("show");
    clearTimeout(chipTimer); chipTimer = setTimeout(() => el.classList.remove("show"), 1800);
  }
  let popQueue = [];
  function flushPops() { const q = popQueue; popQueue = []; q.forEach((p, i) => setTimeout(() => rewardPop(p), 400 + i * 3400)); }
  function rewardPop(p) {
    const el = $("reward"); if (!el) return;
    // Don't cover a panel or the breathing screen: wait until it closes.
    if (document.body.classList.contains("holo-on") || ($("breath") && !$("breath").hidden)) { popQueue.push(p); return; }
    let ic, kicker, big, sub;
    if (p.kind === "badge") { ic = medal(p.B.ic, p.B.t); kicker = "ACHIEVEMENT UNLOCKED"; big = p.B.n; sub = p.B.d + " · +40 XP"; }
    else if (p.kind === "level") { ic = '<svg class="medal t3" viewBox="0 0 64 64" aria-hidden="true"><polygon class="m-out" points="' + HEX_O + '"/><polygon class="m-in" points="' + HEX_I + '"/><text x="32" y="40" class="m-num">' + p.n + '</text></svg>'; kicker = "LEVEL UP"; big = "Level " + p.n + " · " + rankName(p.n); sub = quip("Well done, " + userName() + ".", ["Well done, " + userName() + ".", "Promotion approved. I'll update the paperwork.", "Onwards and upwards, " + userName() + "."]); }
    else if (p.kind === "goal") { ic = medal("chart", 2); kicker = "DAILY GOAL"; big = XP_GOAL + " XP today"; sub = "+25 bonus XP. The day is yours."; }
    else { ic = medal("diamond", 3); kicker = "PERFECT DAY"; big = "Flawless"; sub = "Challenge, chores and a habit. +50 bonus XP."; }
    el.className = "reward rw-" + p.kind;
    el.innerHTML = '<div class="reward-card"><div class="reward-ic"></div><p class="reward-k"></p><p class="reward-big"></p><p class="reward-sub"></p><p class="reward-tap">tap to close</p></div>';
    el.querySelector(".reward-ic").innerHTML = ic;
    el.querySelector(".reward-k").textContent = kicker;
    el.querySelector(".reward-big").textContent = big;
    el.querySelector(".reward-sub").textContent = sub;
    el.hidden = false; void el.offsetWidth; el.classList.add("show");
    blip(p.kind === "level" ? "level" : "badge");
    clearTimeout(el._t);
    const close = () => { el.classList.remove("show"); setTimeout(() => { el.hidden = true; }, 300); };
    el.onclick = close; el._t = setTimeout(close, 3200);
  }
  function renderRank() {
    const X = xpState(), n = levelOf(X.total), lo = levelFloor(n), hi = levelFloor(n + 1);
    const got = Object.keys(X.b).length;
    const line = $("xp-line");
    if (line) line.textContent = "LVL " + n + " · " + rankName(n).toUpperCase() + " · " + X.day.xp + "/" + XP_GOAL + " XP TODAY";
    if (!$("rank-card")) return;
    $("rank-lvl").textContent = n;
    $("rank-name").textContent = rankName(n);
    $("rank-xp").textContent = (X.total - lo) + " / " + (hi - lo) + " XP to level " + (n + 1);
    $("rank-fill").style.width = Math.min(100, (X.total - lo) / (hi - lo) * 100).toFixed(1) + "%";
    $("goal-fill").style.width = Math.min(100, X.day.xp / XP_GOAL * 100).toFixed(1) + "%";
    $("goal-text").textContent = X.day.goal ? "Daily goal hit ✓ (" + X.day.xp + " XP)" : X.day.xp + " / " + XP_GOAL + " XP today";
    $("badge-count").textContent = got + " / " + BADGES.length;
    const shelf = $("badge-shelf"); shelf.innerHTML = "";
    for (const B of BADGES) {
      const b = document.createElement("button");
      const on = !!X.b[B.id];
      b.className = "bdg" + (on ? " on" : "");
      b.innerHTML = medal(B.ic, B.t, !on);
      b.setAttribute("aria-label", (on ? "" : "Locked: ") + B.n);
      b.onclick = () => toast((on ? "🏅 " + B.n + ": " : "🔒 " + B.n + ": ") + B.d + (on ? " · earned " + X.b[B.id] : ""));
      shelf.appendChild(b);
    }
  }
  function answerRank() {
    const X = xpState(), n = levelOf(X.total), hi = levelFloor(n + 1);
    const next = BADGES.filter((B) => !X.b[B.id]).slice(0, 3);
    showOrGo({ kicker: "SERVICE RECORD", big: "LEVEL " + n + " · " + rankName(n).toUpperCase(), sub: X.total + " XP in total. " + (hi - X.total) + " to the next level.",
      rows: [["TODAY", X.day.xp + " / " + XP_GOAL + " XP", X.day.goal ? "ok" : ""], ["BADGES", Object.keys(X.b).length + " / " + BADGES.length, ""]].concat(next.map((B) => ["NEXT", B.n + ": " + B.d, ""])),
      openLabel: "THE LAB" }, () => switchTab("lab"));
    say("Level " + n + ", " + rankName(n) + ". " + X.day.xp + " XP today" + (X.day.goal ? ", goal met." : ", " + (XP_GOAL - X.day.xp) + " to your daily goal."));
  }

  // ---------- Breathing (box breathing, 4 rounds of 4-4-4-4 = about 1 minute) ----------
  let breathTimer = null;
  function startBreath() {
    const el = $("breath"); if (!el) return;
    const P = [["Breathe in", "in"], ["Hold", "hold"], ["Breathe out", "out"], ["Hold", "rest"]];
    let step = 0, sec = 4;
    el.hidden = false; void el.offsetWidth; el.classList.add("show");
    const paint = () => {
      const ph = P[step % 4];
      el.dataset.phase = ph[1];
      $("breath-word").textContent = ph[0];
      $("breath-count").textContent = sec;
      $("breath-left").textContent = "Round " + (Math.floor(step / 4) + 1) + " of 4";
    };
    clearInterval(breathTimer); paint(); blip("tap");
    breathTimer = setInterval(() => {
      sec--;
      if (sec > 0) { $("breath-count").textContent = sec; return; }
      step++; sec = 4;
      if (step >= 16) { stopBreath(true); return; }
      paint(); blip("tap");
    }, DEMO && /#breath/.test(location.hash) ? 100000 : 1000);
  }
  function stopBreath(done) {
    clearInterval(breathTimer);
    const el = $("breath"); if (!el) return;
    el.classList.remove("show"); setTimeout(() => { el.hidden = true; if (popQueue.length) flushPops(); }, 400);
    if (done) { say(quip("Well done.", ["Well done. Calmer already, I trust.", "Systems stabilised. Nicely done.", "That's better."])); bonusXP("breath", 3, 20, "breathing", { breath: 1 }); }
  }

  // ---------- Mood check-in ----------
  const MOODS = [["😞", "Rough"], ["😕", "Meh"], ["😐", "Okay"], ["🙂", "Good"], ["😄", "Great"]];
  function setMood(v) {
    const M = loadJ("mood_log", {});
    const first = !M[dayKey()];
    M[dayKey()] = v;
    const keys = Object.keys(M).sort(); while (keys.length > 120) delete M[keys.shift()];
    saveJ("mood_log", M);
    renderMood();
    if (first) bonusXP("mood", 1, 10, "mood check-in", { mood: 1 });
    return first;
  }
  function renderMood() {
    const box = $("mood-faces"); if (!box) return;
    const M = loadJ("mood_log", {}), today = M[dayKey()];
    box.innerHTML = "";
    MOODS.forEach(([f, label], i) => {
      const b = document.createElement("button");
      b.className = "mood-face" + (today === i + 1 ? " on" : "");
      b.innerHTML = faceSvg(i + 1) + '<small></small>';
      b.lastChild.textContent = label;
      b.setAttribute("aria-label", label);
      b.onclick = () => { setMood(i + 1); blip("done"); };
      box.appendChild(b);
    });
    $("mood-q").textContent = today ? "Logged: " + MOODS[today - 1][1] + ". Tap another to change it." : "How was today, " + userName() + "?";
    // 7-day bar chart
    const svg = $("mood-chart"); let s = "";
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const v = M[dayKey(d)] || 0, x = (6 - i) * 40 + 8, hgt = v * 14;
      s += '<rect x="' + x + '" y="' + (76 - hgt) + '" width="24" height="' + Math.max(2, hgt) + '" rx="5" class="mb' + (v ? " v" + v : " none") + '"/>' +
        '<text x="' + (x + 12) + '" y="92" class="ml">' + "SMTWTFS"[d.getDay()] + '</text>';
    }
    svg.innerHTML = s;
  }
  const MOOD_WORDS = [[/awful|terrible|rough|bad|sad|horrible|down/, 1], [/meh|not great|tired|blah|so so/, 2], [/okay|ok|alright|fine|average/, 3], [/good|nice|decent/, 4], [/great|amazing|awesome|fantastic|excellent|brilliant/, 5]];

  // ---------- Countdowns ----------
  function getCountdowns() { return loadJ("countdowns", []); }
  function daysUntil(date) {
    const [y, m, d] = String(date).split("-").map(Number);
    const t = new Date(y, m - 1, d), now = new Date(); now.setHours(0, 0, 0, 0);
    return Math.round((t - now) / 86400e3);
  }
  const cdText = (n) => n === 0 ? "today!" : n === 1 ? "tomorrow" : n < 0 ? "done" : n + " days";
  function renderCountdowns() {
    const ul = $("cd-list"); if (!ul) return;
    // Remove ones that ended more than a day ago.
    const C = getCountdowns().filter((c) => daysUntil(c.date) >= -1);
    saveJ("countdowns", C);
    C.sort((a, b) => daysUntil(a.date) - daysUntil(b.date));
    ul.innerHTML = C.length ? "" : '<li class="hint">Nothing counting down yet. Add a birthday, a payday, a trip…</li>';
    for (const c of C) {
      const n = daysUntil(c.date);
      const li = document.createElement("li");
      li.className = "cd" + (n <= 7 ? " soon" : "") + (n <= 0 ? " now" : "");
      li.innerHTML = '<span class="cd-n"></span><span class="cd-name"></span><span class="cd-date"></span><button class="cd-x" aria-label="Remove">✕</button>';
      li.querySelector(".cd-n").textContent = n > 1 ? n : cdText(n);
      li.querySelector(".cd-name").textContent = c.name;
      const [y, m, d] = c.date.split("-").map(Number);
      li.querySelector(".cd-date").textContent = (n > 1 ? "days · " : "") + new Date(y, m - 1, d).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
      const x = li.querySelector(".cd-x");
      // Two taps to remove, so a stray tap can't delete it.
      x.onclick = () => {
        if (!x.classList.contains("sure")) { x.classList.add("sure"); x.textContent = "Remove?"; setTimeout(() => { x.classList.remove("sure"); x.textContent = "✕"; }, 3000); return; }
        saveJ("countdowns", getCountdowns().filter((y2) => y2.id !== c.id)); renderCountdowns();
      };
      ul.appendChild(li);
    }
  }
  function countdownByWords(t) {
    const C = getCountdowns(); const words = t.split(" ").filter((w) => w.length > 2);
    let best = null, score = 0;
    for (const c of C) { const nm = normalize(c.name); const s = words.filter((w) => nm.includes(w)).length; if (s > score) { score = s; best = c; } }
    return best;
  }
  function answerCountdown(what) {
    const C = getCountdowns().filter((c) => daysUntil(c.date) >= 0).sort((a, b) => daysUntil(a.date) - daysUntil(b.date));
    if (what) {
      const c = countdownByWords(what);
      if (!c) { say("I don't have a countdown for that. Add one in The Lab and I'll keep track."); return; }
      const n = daysUntil(c.date);
      say(n === 0 ? c.name + " is today!" : n === 1 ? c.name + " is tomorrow." : n + " days until " + c.name + ".");
      return;
    }
    if (!C.length) { say("No countdowns yet. You can add them in The Lab."); return; }
    showOrGo({ kicker: "COUNTDOWNS", rows: C.slice(0, 5).map((c) => [c.name, cdText(daysUntil(c.date)), daysUntil(c.date) <= 7 ? "warn" : ""]), openLabel: "THE LAB" }, () => switchTab("lab"));
    say(C.slice(0, 3).map((c) => c.name + ": " + cdText(daysUntil(c.date))).join(". ") + ".");
  }

  // ---------- Marcus Aurelius, Meditations (George Long translation, 1862: public domain) ----------
  const QUOTES = [
    ["Such as are thy habitual thoughts, such also will be the character of thy mind; for the soul is dyed by the thoughts.", "V.16"],
    ["Very little indeed is necessary for living a happy life.", "VII.67"],
    ["No longer talk at all about the kind of man that a good man ought to be, but be such.", "X.16"],
    ["If it is not right, do not do it: if it is not true, do not say it.", "XII.17"],
    ["The best way of avenging thyself is not to become like the wrong doer.", "VI.6"],
    ["Loss is nothing else but change.", "IX.35"],
    ["Look within. Within is the fountain of good, and it will ever bubble up, if thou wilt ever dig.", "VII.59"],
    ["Do every act of thy life as if it were the last.", "II.5"],
    ["The universe is transformation: life is opinion.", "IV.3"],
    ["Men exist for the sake of one another. Teach them then or bear with them.", "VIII.59"],
    ["Confine thyself to the present.", "VII.29"],
    ["When thou hast been compelled by circumstances to be disturbed in a manner, quickly return to thyself.", "VI.11"],
    ["Let not future things disturb thee, for thou wilt come to them, if it shall be necessary, having with thee the same reason which now thou usest for present things.", "VII.8"],
    ["Take away thy opinion, and then there is taken away the complaint, 'I have been harmed.'", "IV.7"],
    ["Every man lives only this present time, which is an indivisible point.", "III.10"],
    ["Short is the little which remains to thee of life. Live as on a mountain.", "X.15"],
    ["Be like the promontory against which the waves continually break, but it stands firm and tames the fury of the water around it.", "IV.49"],
    ["In the morning when thou risest unwillingly, let this thought be present: I am rising to the work of a human being.", "V.1"],
    ["The art of life is more like the wrestler's art than the dancer's.", "VII.61"],
    ["Nothing happens to any man which he is not formed by nature to bear.", "V.18"],
    ["Receive wealth or prosperity without arrogance; and be ready to let it go.", "VIII.33"],
    ["Whatever any one does or says, I must be good.", "VII.15"],
  ];
  const todayQuote = () => QUOTES[seeded(QUOTES.length, "stoic")];
  function markQuoteRead() {
    const X = xpState();
    if (X.day.quote) return;
    X.day.quote = 1; X.c.quotes = (X.c.quotes || 0) + 1; saveJ("xp", X);
    gainXP(0, "", null);
  }
  function renderQuote() {
    const el = $("quote-text"); if (!el) return;
    const [q, ref] = todayQuote();
    el.textContent = "“" + q + "”"; $("quote-ref").textContent = "Marcus Aurelius · Meditations " + ref;
  }
  function answerQuote(another) {
    const [q, ref] = another ? QUOTES[Math.floor(Math.random() * QUOTES.length)] : todayQuote();
    if (currentTab === "jarvis") holo({ kicker: "MARCUS AURELIUS · MEDITATIONS " + ref, sub: "“" + q + "”", choices: [{ label: "Another", pick: () => answerQuote(true) }] });
    say(q);
    markQuoteRead();
  }

  // ---------- Privacy panel + backup / restore ----------
  // Never put into a backup file, never restored from one: sign-ins, keys, location, caches.
  const SECRET_KEYS = ["access_token", "refresh_token", "expires_at", "pkce_verifier", "pkce_state", "apex_key", "gumroad_token", "sp_scope", "sp_me"];
  const NO_BACKUP = (k) => SECRET_KEYS.includes(k) || k === "wx_loc" || /cache/.test(k) || k === "backup_at";
  const PRIV_GROUPS = [
    ["list", "Lists, reminders & notes", ["lists"]],
    ["target", "Habits, challenge & chores", ["habits", "daily", "challenge_streak", "my_chores", "focus_at", "focus_len"]],
    ["medal", "XP, levels & badges", ["xp", "xp_hist"]],
    ["smile", "Mood & countdowns", ["mood_log", "countdowns"]],
    ["brain", "What I've learned about you", ["learn_log", "learn_alias", "pl_counts", "user_name", "mission_log"]],
    ["gamepad", "Apex accounts & squad", ["apex_accounts", "apex_active", "apex_squad", "fav_maps", /^rp_hist_/, /^apex_day_/, /^apex_journal_v1_/, /^intel_sessions_apex_journal_v1_/]],
    ["gear", "Settings & protocols", ["protocols", "wit", "sounds", "bg_style", "theme", "widget_at", "meals", "cipher", "map_pins", "game_playlist", "shop_goal", "threats_seen", "first_morning", "first_night", "sleep_at", "shop_seen_n", "shop_help_seen"]],
    ["restore", "Subscriptions", ["subs"]],
    ["gear", "AI news: last visit", ["ainews_seen"]],
  ];
  const lsKeys = () => { const a = []; for (let i = 0; i < localStorage.length; i++) a.push(localStorage.key(i)); return a; };
  const kb = (keys) => { const b = keys.reduce((s, k) => s + (localStorage.getItem(k) || "").length + k.length, 0); return b < 1024 ? b + " B" : (b / 1024).toFixed(1) + " KB"; };
  const inGroup = (k, list) => list.some((p) => (p instanceof RegExp ? p.test(k) : p === k));
  function renderPrivacy() {
    const ul = $("priv-list"); if (!ul) return;
    const all = lsKeys(), used = new Set();
    ul.innerHTML = "";
    const row = (ic, name, detail, size, cls) => {
      const li = document.createElement("li"); li.className = "priv-row " + (cls || "");
      li.innerHTML = '<span class="pr-ic"></span><span class="pr-name"></span><span class="pr-d"></span>';
      li.children[0].innerHTML = icon(ic); li.children[1].textContent = name; li.children[2].textContent = detail + (size ? " · " + size : "");
      ul.appendChild(li);
    };
    for (const [ic, name, list] of PRIV_GROUPS) {
      const ks = all.filter((k) => inGroup(k, list)); ks.forEach((k) => used.add(k));
      row(ic, name, ks.length ? "saved" : "nothing yet", ks.length ? kb(ks) : "", ks.length ? "" : "dim");
    }
    const has = (k) => localStorage.getItem(k) != null;
    SECRET_KEYS.forEach((k) => used.add(k)); used.add("wx_loc"); used.add("backup_at");
    const signs = [has("refresh_token") || has("access_token") ? "Spotify" : "", has("apex_key") ? "Apex key" : "", has("gumroad_token") ? "Gumroad" : ""].filter(Boolean);
    row("key", "Sign-ins & keys", (signs.length ? signs.join(", ") : "none") + " · never in backups", "", "lock");
    row("pin", "Weather location", (has("wx_loc") ? "saved" : "not set") + " · never in backups", "", "lock");
    const rest = all.filter((k) => !used.has(k));
    row("folder", "Temporary caches", rest.length ? "saved" : "empty", rest.length ? kb(rest) : "", "dim");
    const at = Number(localStorage.getItem("backup_at")) || 0;
    $("backup-when").textContent = at ? "Last backup: " + new Date(at).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "No backup saved yet. I'd recommend one.";
  }
  // Worth a nudge once there's a few days of data and no backup in the last two weeks.
  function backupDue() {
    const at = Number(localStorage.getItem("backup_at")) || 0;
    return Object.keys(loadJ("mission_log", {})).length >= 3 && Date.now() - at > 14 * 864e5;
  }
  function backupData() {
    const data = {};
    for (const k of lsKeys()) if (!NO_BACKUP(k)) data[k] = localStorage.getItem(k);
    return { app: "jarvis-hub", version: Number(window.JARVIS_VERSION || 0), made: new Date().toISOString(), data };
  }
  async function saveBackup() {
    const json = JSON.stringify(backupData(), null, 1);
    const name = "jarvis-backup-" + dayKey() + ".json";
    let ok = false;
    try {
      const file = new File([json], name, { type: "application/json" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); ok = true; }
    } catch (e) { if (e && e.name === "AbortError") return; }
    if (!ok) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    localStorage.setItem("backup_at", String(Date.now()));
    renderPrivacy();
    toast("💾 Backup saved. Keep it in your Files app.");
    bonusXP("backup", 1, 15, "backup", { backups: 1 });
  }
  // Read a backup file. Only plain saved settings are accepted, never sign-ins or keys.
  function parseBackup(text) {
    let o; try { o = JSON.parse(text); } catch (_) { return null; }
    if (!o || o.app !== "jarvis-hub" || !o.data || typeof o.data !== "object") return null;
    const data = {};
    for (const [k, v] of Object.entries(o.data)) {
      if (!/^[A-Za-z0-9_]{1,60}$/.test(k) || k.startsWith("__") || NO_BACKUP(k) || typeof v !== "string" || v.length > 500000) continue;
      data[k] = v;
    }
    return { made: o.made, data };
  }
  // ---- the careful modal (erase + restore) ----
  let undoSnap = null, undoTimer = null;
  const snapshot = () => { const s = {}; lsKeys().forEach((k) => { s[k] = localStorage.getItem(k); }); return s; };
  function restoreSnap(s) { localStorage.clear(); Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, v)); }
  const ERASE_SETS = {
    learn: { label: "What Jarvis has learned", keys: (k) => inGroup(k, PRIV_GROUPS[4][2]) },
    keys: { label: "Sign-ins & keys", keys: (k) => SECRET_KEYS.includes(k) },
    all: { label: "Everything", keys: () => true },
  };
  function openGuard(html) {
    const m = $("guard"); m.innerHTML = '<div class="guard-card">' + html + '</div>';
    m.hidden = false; void m.offsetWidth; m.classList.add("show");
    return m;
  }
  function closeGuard() { const m = $("guard"); m.classList.remove("show"); setTimeout(() => { m.hidden = true; m.innerHTML = ""; }, 250); }
  function eraseStep1() {
    const m = openGuard(
      '<p class="guard-k">🛡 ERASE DATA · STEP 1 OF 3</p><p class="guard-big">What should I erase?</p>' +
      '<label class="guard-opt"><input type="radio" name="er" value="learn" checked> <span><b>What I\'ve learned</b><small>Command history, taught phrases, activity log</small></span></label>' +
      '<label class="guard-opt"><input type="radio" name="er" value="keys"> <span><b>Sign-ins & keys</b><small>Spotify login, Apex key, Gumroad key</small></span></label>' +
      '<label class="guard-opt danger"><input type="radio" name="er" value="all"> <span><b>Everything</b><small>All lists, habits, XP, badges, settings, sign-ins</small></span></label>' +
      '<p class="guard-note">Tip: save a backup first. Erasing can only be undone for 30 seconds.</p>' +
      '<div class="guard-btns"><button class="g-cancel">Cancel</button><button class="g-backup">💾 Backup first</button><button class="g-next">Next ›</button></div>');
    m.querySelector(".g-cancel").onclick = closeGuard;
    m.querySelector(".g-backup").onclick = saveBackup;
    m.querySelector(".g-next").onclick = () => eraseStep2(m.querySelector("input[name=er]:checked").value);
  }
  function eraseStep2(which) {
    const set = ERASE_SETS[which];
    const m = openGuard(
      '<p class="guard-k">🛡 ERASE DATA · STEP 2 OF 3</p><p class="guard-big"></p>' +
      '<p class="guard-note">To make sure this isn\'t a mis-tap, type <b>ERASE</b> below.</p>' +
      '<input class="guard-input" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Type ERASE">' +
      '<div class="guard-btns"><button class="g-cancel">Cancel</button><button class="g-next" disabled>Next ›</button></div>');
    m.querySelector(".guard-big").textContent = "Erase: " + set.label;
    const inp = m.querySelector(".guard-input"), nx = m.querySelector(".g-next");
    inp.oninput = () => { nx.disabled = inp.value.trim().toUpperCase() !== "ERASE"; };
    m.querySelector(".g-cancel").onclick = closeGuard;
    nx.onclick = () => { if (!nx.disabled) eraseStep3(which); };
  }
  function eraseStep3(which) {
    const set = ERASE_SETS[which];
    const m = openGuard(
      '<p class="guard-k">🛡 ERASE DATA · STEP 3 OF 3</p><p class="guard-big"></p>' +
      '<p class="guard-note">Press and <b>hold</b> the red button for 3 seconds. Let go to stop.</p>' +
      '<button class="g-hold"><span class="g-hold-fill"></span><span class="g-hold-t">HOLD TO ERASE</span></button>' +
      '<div class="guard-btns"><button class="g-cancel">Cancel</button></div>');
    m.querySelector(".guard-big").textContent = "Erase: " + set.label;
    m.querySelector(".g-cancel").onclick = closeGuard;
    const hb = m.querySelector(".g-hold"), fill = m.querySelector(".g-hold-fill");
    let t0 = 0, raf = 0;
    const stop = () => { cancelAnimationFrame(raf); t0 = 0; fill.style.width = "0%"; hb.classList.remove("holding"); };
    const tick = () => {
      const p = Math.min(1, (Date.now() - t0) / 3000);
      fill.style.width = (p * 100).toFixed(1) + "%";
      if (p >= 1) { stop(); doErase(which); return; }
      raf = requestAnimationFrame(tick);
    };
    const start = (e) => { e.preventDefault(); if (t0) return; t0 = Date.now(); hb.classList.add("holding"); raf = requestAnimationFrame(tick); };
    hb.addEventListener("pointerdown", start);
    ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => hb.addEventListener(ev, stop));
    hb.addEventListener("contextmenu", (e) => e.preventDefault());
  }
  function armUndo(label) {
    let left = 30;
    const m = openGuard('<p class="guard-k">🛡 DONE</p><p class="guard-big"></p><p class="guard-note g-left"></p>' +
      '<div class="guard-btns"><button class="g-undo">↶ Undo</button><button class="g-ok">OK</button></div>');
    m.querySelector(".guard-big").textContent = label;
    const paint = () => { m.querySelector(".g-left").textContent = "You can undo this for " + left + " more second" + (left === 1 ? "" : "s") + "."; };
    paint();
    clearInterval(undoTimer);
    const finish = () => { clearInterval(undoTimer); undoSnap = null; closeGuard(); setTimeout(() => location.reload(), 300); };
    undoTimer = setInterval(() => { left--; if (left <= 0) finish(); else paint(); }, 1000);
    m.querySelector(".g-undo").onclick = () => { clearInterval(undoTimer); if (undoSnap) restoreSnap(undoSnap); undoSnap = null; closeGuard(); toast("↶ Undone. Everything is back."); setTimeout(() => location.reload(), 900); };
    m.querySelector(".g-ok").onclick = finish;
  }
  function doErase(which) {
    undoSnap = snapshot();
    const set = ERASE_SETS[which];
    lsKeys().filter((k) => set.keys(k)).forEach((k) => localStorage.removeItem(k));
    if (which === "all") try { sessionStorage.clear(); } catch (_) {}
    armUndo("Erased: " + set.label);
  }
  function restoreFlow(file) {
    const r = new FileReader();
    r.onload = () => {
      const B = parseBackup(String(r.result || ""));
      if (!B || !Object.keys(B.data).length) { toast("⚠️ That file isn't a Jarvis backup. Nothing was changed."); return; }
      let lv = "";
      try { lv = " · Level " + levelOf((JSON.parse(B.data.xp || "{}").total) || 0); } catch (_) {}
      const m = openGuard('<p class="guard-k">📂 RESTORE BACKUP</p><p class="guard-big"></p><p class="guard-note">This replaces your lists, habits, XP and settings on this phone with the ones in the backup. Your sign-ins and location stay as they are. You can undo for 30 seconds.</p>' +
        '<div class="guard-btns"><button class="g-cancel">Cancel</button><button class="g-next">Restore</button></div>');
      m.querySelector(".guard-big").textContent = "Backup from " + (B.made ? new Date(B.made).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "an unknown date") + lv;
      m.querySelector(".g-cancel").onclick = closeGuard;
      m.querySelector(".g-next").onclick = () => {
        undoSnap = snapshot();
        lsKeys().filter((k) => !NO_BACKUP(k)).forEach((k) => localStorage.removeItem(k));
        Object.entries(B.data).forEach(([k, v]) => localStorage.setItem(k, v));
        armUndo("Backup restored");
      };
    };
    r.readAsText(file);
  }
  function initV23() {
    document.querySelectorAll("[data-ic]").forEach((e) => { e.innerHTML = icon(e.dataset.ic); });
    const tap = (id, fn) => { const e = $(id); if (e) e.onclick = fn; };
    tap("breath-go", startBreath);
    tap("breath-stop", () => stopBreath(false));
    tap("xp-line", () => switchTab("lab"));
    tap("backup-save", saveBackup);
    tap("backup-load", () => $("backup-file").click());
    tap("erase-open", eraseStep1);
    const bf = $("backup-file");
    if (bf) bf.onchange = () => { const f = bf.files && bf.files[0]; bf.value = ""; if (f) restoreFlow(f); };
    const cf = $("cd-form");
    if (cf) {
      const di = $("cd-date"); di.min = dayKey();
      cf.onsubmit = (e) => {
        e.preventDefault();
        const name = $("cd-name").value.trim().slice(0, 60), date = di.value;
        if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast("Add a name and a date."); return; }
        if (daysUntil(date) < 0) { toast("That date has already passed."); return; }
        const C = getCountdowns(); C.push({ id: String(Date.now()), name, date }); saveJ("countdowns", C.slice(-30));
        $("cd-name").value = ""; di.value = ""; renderCountdowns(); blip("done");
      };
    }
    renderRank(); renderQuote();
  }
  function renderV23Lab() { renderRank(); renderMood(); renderCountdowns(); renderPrivacy(); renderV24Lab(); }

  // ======================================================================
  // v1.024: Themes (Batcomputer, Night Ops, Desert) + home screen widget.
  // All looks are original designs: no logos, film art or sounds.
  // ======================================================================
  const THEMES = [
    { id: "jarvis", n: "Jarvis", d: "Classic blue HUD", lvl: 1, sw: ["#05070d", "#4fd8ff", "#ffb347"], name: "JARVIS", meta: "#05070d" },
    { id: "bat", n: "Batcomputer", d: "Comic-book night console", lvl: 1, sw: ["#070b18", "#ffd400", "#76b6ff"], name: "BATCOMPUTER", meta: "#070b18",
      ring: "BATCOMPUTER · NIGHT WATCH · ALL SENSORS ONLINE · CASE FILES SECURED · VOICE LINK ACTIVE · ", greet: "What's the case?" },
    { id: "noir", n: "Batman · Red Rain", d: "Rainy city, lens cam, the signal", lvl: 1, sw: ["#0b0909", "#d8262a", "#e0a050"], name: "BATMAN", meta: "#0b0909",
      greet: "Night " + Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0)) / 864e5) + ".", tab: "Signal", os: "LENS CAM", label: "Batman" },
    { id: "night", n: "Night Ops", d: "Violet stars", lvl: 3, sw: ["#06040e", "#967cff", "#ff80c4"], name: "JARVIS", meta: "#06040e" },
    { id: "desert", n: "Desert", d: "Sand and sunset", lvl: 5, sw: ["#0e0905", "#f2a858", "#5cd4c8"], name: "JARVIS", meta: "#0e0905" },
  ];
  const DEFAULT_RING = "JARVIS · VOICE INTERFACE · SYSTEMS NOMINAL · NEURAL LINK ACTIVE · AUDIO ONLINE · ";
  let themeRGBCache = {};
  function themeRGB(name, fallback) {
    if (!(name in themeRGBCache)) themeRGBCache[name] = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return themeRGBCache[name] || fallback;
  }
  const themeOf = (id) => THEMES.find((T) => T.id === id) || THEMES[0];
  const myLevel = () => levelOf(xpState().total);
  function currentTheme() {
    const T = themeOf(localStorage.getItem("theme") || "jarvis");
    return myLevel() >= T.lvl ? T : THEMES[0];
  }
  function applyTheme(T) {
    const root = document.documentElement;
    if (T.id === "jarvis") delete root.dataset.theme; else root.dataset.theme = T.id;
    themeRGBCache = {};
    const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute("content", T.meta);
    const brand = document.querySelector(".brand");
    if (brand) brand.lastChild.textContent = T.name;
    const ring = document.querySelector('textPath[href="#textRing"]'); if (ring) ring.textContent = T.ring || DEFAULT_RING;
    const big = document.querySelector(".greet-big"); if (big) big.textContent = T.greet || "How can I help?";
    const bc = document.querySelector(".boot-corner.tl"); if (bc && bc.firstChild) bc.firstChild.textContent = (T.os || T.name + " OS") + " ";
    const tb = document.querySelector('.tabbtn[data-tab="jarvis"]'); if (tb && tb.lastChild) tb.lastChild.textContent = T.tab || (T.id === "bat" ? "Console" : "Jarvis");
    const ver = document.querySelector(".version"); if (ver) ver.textContent = (T.label || (T.id === "bat" ? "Batcomputer" : "Jarvis")) + " v" + verLabel();
  }
  // Returns a sentence for Jarvis to say.
  function setTheme(id) {
    const T = themeOf(id), lv = myLevel();
    if (lv < T.lvl) return T.n + " unlocks at level " + T.lvl + ". You're level " + lv + ". Keep at it.";
    localStorage.setItem("theme", T.id);
    if (T.id === "bat" || T.id === "noir") localStorage.setItem("bat_pick", T.id);
    applyTheme(T); renderThemes(); renderModeSw(); renderWidgetMock(); alfredText = ""; renderAlfred(); blip("done");
    if (T.id === "bat" && !witOn()) return "Batcomputer online. Alfred here.";
    if (T.id === "bat") return quip("Batcomputer online.", ["Batcomputer online. The night is ours.", "Batcomputer online. I'll keep the lights low.", "Switching to the Batcomputer. Very dramatic."]);
    if (T.id === "noir") return quip("Signal's up.", ["Signal's up. It's raining, naturally.", "Lens cam on. The city's all yours.", "Red rain mode. I've dimmed the lights."]);
    if (T.id === "jarvis") return quip("Back to the classic look.", ["Back to the classic look. It suits you.", "Classic blue restored."]);
    return T.n + " theme on.";
  }
  // One-tap Jarvis / Batman switch in the top bar. Batman = the last Batman look used (Red Rain by default).
  function renderModeSw() {
    const id = currentTheme().id, bat = id === "bat" || id === "noir";
    document.querySelectorAll("#mode-sw button").forEach((b) => b.classList.toggle("on", (b.dataset.mode === "batman") === bat));
  }
  function initModeSw() {
    document.querySelectorAll("#mode-sw button").forEach((b) => b.onclick = () => {
      const want = b.dataset.mode === "batman" ? (localStorage.getItem("bat_pick") || "noir") : "jarvis";
      if (currentTheme().id === want) return;
      const msg = setTheme(want); renderModeSw(); toast(msg);
    });
    renderModeSw();
  }
  function renderThemes() {
    const g = $("theme-grid"); if (!g) return;
    const cur = currentTheme(), lv = myLevel();
    g.innerHTML = "";
    for (const T of THEMES) {
      const b = document.createElement("button");
      const locked = lv < T.lvl;
      b.type = "button";
      b.className = "theme-sw" + (T.id === cur.id ? " on" : "") + (locked ? " locked" : "");
      b.innerHTML = '<span class="sw">' + T.sw.map((c, i) => '<i style="background:' + c + ";flex:" + (i ? 1 : 2) + '"></i>').join("") + "</span>" +
        "<b>" + esc(T.n.toUpperCase()) + "</b><small>" + (locked ? icon("lock") + " Unlocks at level " + T.lvl : T.id === cur.id ? "● ACTIVE" : esc(T.d)) + "</small>";
      b.onclick = () => { const msg = setTheme(T.id); if (locked) toast(msg); };
      g.appendChild(b);
    }
  }

  // ---------- Home screen widget (via the free Scriptable app) ----------
  function widgetPayload() {
    const X = xpState(), n = levelOf(X.total), lo = levelFloor(n), hi = levelFloor(n + 1), D = dailyState(), T = currentTheme();
    const hex = (h) => h.replace("#", "");
    const P = { v: 1, at: Date.now(), date: dayKey(), lvl: n, rank: rankName(n), into: X.total - lo, need: hi - lo, today: X.day.xp, goal: XP_GOAL,
      ch: { t: CHALLENGES[D.ch].t, done: !!D.done }, chores: D.chores.map((c) => ({ t: c.t, done: !!c.done })),
      th: { id: T.id, name: T.name, bg: hex(T.sw[0]), c: hex(T.sw[1]), a: hex(T.sw[2]) } };
    if (T.id === "bat" || T.id === "noir") { try { P.alfred = alfredLine(); } catch (_) {} }
    try {
      const br = apexData && apexData.battle_royale, rk = apexData && apexData.ranked;
      if (br && br.current) P.map = { now: br.current.map, end: br.current.end || 0, next: br.next && br.next.map, ranked: rk && rk.current && rk.current.map };
    } catch (_) {}
    return P;
  }
  function renderWidgetMock() {
    const host = $("widget-mock"); if (!host) return;
    const P = widgetPayload();
    const mp = P.map || (DEMO ? { now: "World's Edge", next: "Olympus", ranked: "E-District", end: Math.floor(Date.now() / 1000) + 2460 } : null);
    const left = mp && mp.end ? formatLeft(Math.max(0, mp.end - Math.floor(Date.now() / 1000))) : "";
    host.innerHTML =
      '<div class="wmock t-' + P.th.id + '" style="--wbg:#' + P.th.bg + ";--wc:#" + P.th.c + ";--wa:#" + P.th.a + '">' +
        '<div class="wm-top"><span>' + esc(P.th.name) + '</span><span>LVL ' + P.lvl + " · " + esc(P.rank.toUpperCase()) + "</span></div>" +
        '<div class="wm-bar"><i style="width:' + Math.min(100, P.into / P.need * 100).toFixed(0) + '%"></i></div>' +
        '<div class="wm-cols"><div class="wm-l"><p class="wm-h">TODAY · ' + P.today + "/" + P.goal + " XP</p>" +
          P.chores.map((c) => '<p class="wm-row' + (c.done ? " done" : "") + '">' + (c.done ? "■" : "□") + " " + esc(c.t) + "</p>").join("") +
          '<p class="wm-row ch' + (P.ch.done ? " done" : "") + '">' + (P.ch.done ? "★" : "☆") + " " + esc(P.ch.t) + "</p></div>" +
        '<div class="wm-r"><p class="wm-h">APEX · PUBS</p>' +
          (mp ? '<p class="wm-map">' + esc(mp.now) + '</p><p class="wm-sub">' + esc(left) + '</p><p class="wm-sub">Next: ' + esc(mp.next || "?") + '</p><p class="wm-h">RANKED</p><p class="wm-sub b">' + esc(mp.ranked || "?") + "</p>"
              : '<p class="wm-sub">Add your Apex key in the Apex tab</p>') +
        "</div></div>" + (P.alfred ? '<p class="wm-alf">' + esc(P.alfred) + " — A.</p>" : "") + "</div>" +
      '<p class="wm-cap">How it will look on your home screen (medium widget)</p>';
    const at = Number(localStorage.getItem("widget_at") || 0);
    const w = $("widget-when"); if (w) w.textContent = at ? "Last sent to the widget: " + new Date(at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "Not sent to the widget yet.";
  }
  let widgetCode = "";
  function loadWidgetCode() {
    if (widgetCode) return Promise.resolve(widgetCode);
    return fetch("widget.js?v=" + (window.JARVIS_VERSION || 0)).then((r) => (r.ok ? r.text() : "")).then((t) => (widgetCode = t)).catch(() => "");
  }
  async function copyWidgetCode() {
    const code = widgetCode || (await loadWidgetCode());
    if (!code) { toast("Couldn't load the widget code. Check your internet."); return; }
    try { await navigator.clipboard.writeText(code); toast("Copied. Now paste it into a new Scriptable script named Jarvis."); blip("done"); }
    catch (_) { window.open("widget.js", "_blank"); toast("Opened the code. Tap and hold › Select All › Copy."); }
  }
  // Opens Scriptable with today's numbers. Everything stays on this phone.
  function sendToWidget() {
    const P = widgetPayload();
    let url = "scriptable:///run/Jarvis?d=" + encodeURIComponent(JSON.stringify(P));
    if (APEX_KEY) url += "&k=" + encodeURIComponent(APEX_KEY);
    localStorage.setItem("widget_at", String(Date.now()));
    renderWidgetMock();
    if (DEMO) { toast("Demo: would open Scriptable now."); return; }
    location.href = url;
  }

  // ======================================================================
  // v1.026: Daily cipher. Original symbol alphabet (drawn on a 3x3 dot grid),
  // a new short message every day, hints from Alfred, XP for solving.
  // ======================================================================
  const CIPHER_PHRASES = [
    "CHECK THE DOCKS", "FOLLOW THE RAIN", "LOOK UP", "WATCH THE BRIDGE", "NOTHING IS RANDOM", "LIGHTS OUT AT MIDNIGHT",
    "THE KEY IS IN THE CLOCK", "MEET ME UNDER THE SIGNAL", "TRUST NO ONE", "THE TRUTH IS ON THE ROOF", "DRINK SOME WATER",
    "FINISH THE DISHES", "GO TO BED EARLY", "THE MAP HAS A SECRET", "COUNT THE STAIRS", "THE NORTH TOWER", "SILENCE IS LOUD",
    "THREE KNOCKS THEN WAIT", "THE CITY IS WATCHING", "FIND THE RED DOOR", "EVERY CLUE MATTERS", "THE TRAIN LEAVES AT TWO",
    "STAY IN THE SHADOWS", "THE ANSWER IS NEAR", "READ BETWEEN THE LINES", "WIN ONE MORE GAME", "CLEAN YOUR ROOM DETECTIVE",
    "ALFRED KNOWS", "THE RAIN HIDES FOOTSTEPS", "WALK THE LONG WAY HOME",
  ];
  // Each letter = a few strokes between points of a 3x3 grid. Generated once from a fixed seed.
  const CIPHER_GLYPHS = (() => {
    const pts = [[3, 3], [10, 3], [17, 3], [3, 10], [10, 10], [17, 10], [3, 17], [10, 17], [17, 17]];
    let h = 7331; const rnd = () => { h = (Math.imul(h ^ (h >>> 13), 1103515245) + 12345) >>> 0; return h / 4294967296; };
    const seen = new Set(), out = {};
    for (const L of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      let d, key;
      do {
        const n = 2 + Math.floor(rnd() * 2), segs = [];
        for (let i = 0; i < n; i++) { const a = Math.floor(rnd() * 9); let b = Math.floor(rnd() * 9); if (b === a) b = (a + 4) % 9; segs.push([a, b].sort().join("-")); }
        key = [...new Set(segs)].sort().join("|");
        d = key.split("|").map((sg) => { const [a, b] = sg.split("-").map(Number); return "M" + pts[a].join(" ") + "L" + pts[b].join(" "); }).join("") + (rnd() < 0.5 ? "M" + pts[Math.floor(rnd() * 9)].join(" ") + "h.01" : "");
      } while (seen.has(key));
      seen.add(key); out[L] = d;
    }
    return out;
  })();
  const glyph = (L) => '<svg class="cg" viewBox="0 0 20 20" aria-hidden="true"><path d="' + CIPHER_GLYPHS[L] + '"/></svg>';
  function cipherState() {
    let C = loadJ("cipher", null);
    if (!C || C.date !== dayKey()) { C = { date: dayKey(), p: seeded(CIPHER_PHRASES.length, "cipher"), hints: 0, solved: false }; saveJ("cipher", C); }
    return C;
  }
  function cipherRevealed(C) {
    const phrase = CIPHER_PHRASES[C.p], freq = {};
    for (const ch of phrase.replace(/ /g, "")) freq[ch] = (freq[ch] || 0) + 1;
    const order = Object.keys(freq).sort((a, b) => freq[b] - freq[a] || a.localeCompare(b));
    return new Set(C.solved ? order : order.slice(0, 2 + C.hints));
  }
  function renderCipher() {
    const box = $("cipher-box"); if (!box) return;
    const C = cipherState(), phrase = CIPHER_PHRASES[C.p], rev = cipherRevealed(C);
    box.innerHTML = phrase.split(" ").map((w) => '<span class="cw">' + [...w].map((L) =>
      '<span class="cl' + (rev.has(L) ? " rev" : "") + '">' + glyph(L) + "<b>" + (rev.has(L) ? L : "") + "</b></span>").join("") + "</span>").join("");
    $("cipher-card").classList.toggle("solved", C.solved);
    $("cipher-msg").textContent = C.solved ? "Solved. Well done, detective." : "Hints used: " + C.hints + " of 3 · worth " + Math.max(10, 40 - C.hints * 10) + " XP";
    $("cipher-hint").disabled = C.solved || C.hints >= 3;
    $("cipher-input").disabled = C.solved;
  }
  function initCipher() {
    const f = $("cipher-form"); if (!f) return;
    f.onsubmit = (e) => {
      e.preventDefault();
      const C = cipherState(), want = CIPHER_PHRASES[C.p].replace(/[^A-Z]/g, ""), got = $("cipher-input").value.toUpperCase().replace(/[^A-Z]/g, "");
      if (!got) return;
      if (got === want) {
        C.solved = true; saveJ("cipher", C); renderCipher();
        bonusXP("cipher", 1, Math.max(10, 40 - C.hints * 10), "cipher", { ciphers: 1 });
        say(isAlfred() ? "Cracked it. I'd expect nothing less." : "Cipher cracked. Nicely done.");
      } else { toast(isAlfred() ? "Not quite. Look at the short words first." : "Not quite. Try again."); blip("error"); }
    };
    $("cipher-hint").onclick = () => {
      const C = cipherState(); if (C.solved || C.hints >= 3) return;
      C.hints++; saveJ("cipher", C); renderCipher();
      toast(isAlfred() ? "Alfred: I've filled in another letter. Don't tell anyone." : "Another letter revealed.");
    };
    renderCipher();
  }


  // ======================================================================
  // v1.026: Alfred's journal. A handwritten page for each day, written from
  // what Jarvis already logs on this phone (nothing new is collected).
  // ======================================================================
  let journalIdx = 0;
  function journalDays() {
    const L = loadJ("mission_log", {}), XH = loadJ("xp_hist", {}), M = loadJ("mood_log", {}), F = loadJ("meals", {});
    const days = new Set([...Object.keys(L), ...Object.keys(XH), ...Object.keys(M), ...Object.keys(F), dayKey()]);
    return [...days].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().slice(0, 30);
  }
  function journalPage(k) {
    const d = loadJ("mission_log", {})[k] || {}, xp = loadJ("xp_hist", {})[k] || 0, mood = loadJ("mood_log", {})[k], meals = loadJ("meals", {})[k] || 0;
    const dt = new Date(k + "T12:00:00"), night = Math.floor((dt - new Date(dt.getFullYear(), 0, 0)) / 864e5);
    const lines = [];
    if (xp) lines.push(xp + " XP earned." + (xp >= XP_GOAL ? " Goal met, I'll note." : ""));
    if (d.chores) lines.push(d.chores + " small job" + (d.chores > 1 ? "s" : "") + " done around the house.");
    if (d.challenge) lines.push("Took on the day's challenge, and won.");
    if (d.habits && d.habits.length) lines.push("Kept up with " + d.habits.join(" and ").toLowerCase() + ".");
    if (d.todos) lines.push(d.todos + " thing" + (d.todos > 1 ? "s" : "") + " crossed off the list.");
    if (d.focus) lines.push(d.focus + " minutes of proper focus.");
    if (d.rp) lines.push(d.rp > 0 ? "Ranked went well: +" + d.rp + " RP." : "Ranked was unkind: " + d.rp + " RP. It happens.");
    if (d.music && d.music.length) lines.push("Music of the day: " + d.music.slice(-2).join(", ") + ".");
    if (meals) lines.push("Ate " + (meals > 1 ? meals + " times" : "once") + ". Good.");
    if (mood) lines.push("Mood: " + MOODS[mood - 1][1].toLowerCase() + ".");
    let close;
    if (!lines.length) close = k === dayKey() ? "Nothing written yet tonight. The page is waiting." : "A quiet day. Those are allowed.";
    else if (xp >= XP_GOAL || (d.rp || 0) > 0) close = "A good day's work. I'm proud of you, for what it's worth.";
    else if (mood && mood <= 2) close = "A hard one. Tomorrow is a fresh page.";
    else close = "Steady progress. That's how it's done.";
    return { title: "Night " + night, date: dt.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" }), lines, close };
  }
  function renderJournal() {
    const box = $("journal-page"); if (!box) return;
    const days = journalDays(); journalIdx = Math.max(0, Math.min(journalIdx, days.length - 1));
    const P = journalPage(days[journalIdx]);
    box.innerHTML = '<p class="jp-h">' + esc(P.title) + ' <small>' + esc(P.date) + '</small></p>' +
      P.lines.map((l) => '<p class="jp-l">' + esc(l) + "</p>").join("") + '<p class="jp-c">' + esc(P.close) + '</p><p class="jp-s">— A.</p>';
    $("journal-prev").disabled = journalIdx >= days.length - 1;
    $("journal-next").disabled = journalIdx <= 0;
    $("journal-count").textContent = "page " + (days.length - journalIdx) + " of " + days.length;
    box.classList.remove("turn"); void box.offsetWidth; box.classList.add("turn");
  }
  function initJournal() {
    const p = $("journal-prev"), n = $("journal-next"); if (!p) return;
    p.onclick = () => { journalIdx++; renderJournal(); blip("tap"); };
    n.onclick = () => { journalIdx--; renderJournal(); blip("tap"); };
    renderJournal();
  }


  // ======================================================================
  // v1.026: Dark city map. Free CARTO dark map tiles (OpenStreetMap data),
  // pinned to the weather location already saved on this phone. Pins you add
  // stay on this phone. Leaflet is bundled with the app (vendor/leaflet).
  // ======================================================================
  let cityMap = null, mapPinsLayer = null, leafletLoading = null;
  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletLoading) return leafletLoading;
    leafletLoading = new Promise((ok, bad) => {
      const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "vendor/leaflet/leaflet.css"; document.head.appendChild(css);
      const js = document.createElement("script"); js.src = "vendor/leaflet/leaflet.js"; js.onload = ok; js.onerror = bad; document.head.appendChild(js);
    });
    return leafletLoading;
  }
  const getPins = () => loadJ("map_pins", []);
  function pinIcon(kind) { return L.divIcon({ className: "cm-pin " + kind, html: "<i></i>", iconSize: [18, 18], iconAnchor: [9, 9] }); }
  function drawPins(loc) {
    if (!cityMap) return;
    if (mapPinsLayer) mapPinsLayer.remove();
    mapPinsLayer = L.layerGroup().addTo(cityMap);
    L.marker([loc.lat, loc.lon], { icon: pinIcon("home") }).addTo(mapPinsLayer).bindTooltip(isAlfred() ? "Home base" : "Home", { permanent: true, direction: "right", className: "cm-tip" });
    for (const a of (wxAlerts || []).slice(0, 2)) {
      L.circle([loc.lat, loc.lon], { radius: 6000, className: "cm-alert" }).addTo(mapPinsLayer);
      L.marker([loc.lat + 0.03, loc.lon - 0.05], { icon: pinIcon("alert") }).addTo(mapPinsLayer).bindTooltip("⚠ " + (a.event || "Alert"), { permanent: true, direction: "right", className: "cm-tip alert" });
    }
    getPins().forEach((p, i) => {
      const m = L.marker([p.lat, p.lon], { icon: pinIcon("spot") }).addTo(mapPinsLayer).bindTooltip(p.name, { permanent: true, direction: "right", className: "cm-tip" });
      m.on("click", () => { if (confirmRemovePin === i) { const P = getPins(); P.splice(i, 1); saveJ("map_pins", P); confirmRemovePin = -1; drawPins(loc); toast("Pin removed."); } else { confirmRemovePin = i; toast("Tap the pin again to remove " + p.name + "."); } });
    });
  }
  let confirmRemovePin = -1, pendingPin = null;

  // v1.026: 3D cave (three.js, loaded only when opened; all shapes drawn in code)
  let caveRun = null;
  async function openCave() {
    const box = $("cave"); if (!box || caveRun) return;
    box.hidden = false; document.body.classList.add("cave-open");
    const T = currentTheme(); $("cave-title").textContent = T.id === "jarvis" ? "THE WORKSHOP" : T.id === "desert" ? "THE BUNKER" : "THE CAVE";
    let THREE;
    try { THREE = await import("./vendor/three.module.min.js"); } catch (_) { toast("The 3D view couldn't load."); closeCave(); return; }
    const cv = $("cave-cv"), rgb = (n, f) => (themeRGB(n, f)).split(",").map((x) => +x / 255);
    const C = rgb("--c", "120,200,255"), A = rgb("--a", "255,190,80");
    const col = (a) => new THREE.Color(a[0], a[1], a[2]);
    const R = new THREE.WebGLRenderer({ canvas: cv, antialias: true, preserveDrawingBuffer: DEMO });
    R.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x05070b); scene.fog = new THREE.FogExp2(0x05070b, 0.055);
    const cam = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
    scene.add(new THREE.HemisphereLight(col(C), 0x020304, 0.35));
    const key = new THREE.PointLight(col(C), 30, 18); key.position.set(0, 3.2, -3.2); scene.add(key);
    const warm = new THREE.PointLight(col(A), 14, 12); warm.position.set(3, 1.5, 2); scene.add(warm);
    const sky = new THREE.SpotLight(0x9fb4d0, 40, 20, 0.35, 0.6); sky.position.set(-2, 9, 1); sky.target.position.set(-2, 0, 1); scene.add(sky, sky.target);
    // floor + water sheen
    const floor = new THREE.Mesh(new THREE.CircleGeometry(16, 48), new THREE.MeshStandardMaterial({ color: 0x0b0e13, roughness: 0.35, metalness: 0.6 }));
    floor.rotation.x = -Math.PI / 2; scene.add(floor);
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.4, 0.25, 6), new THREE.MeshStandardMaterial({ color: 0x151a22, roughness: 0.5, metalness: 0.7 }));
    deck.position.set(0, 0.12, -2.2); scene.add(deck);
    // rock walls + stalactites
    const rock = new THREE.MeshStandardMaterial({ color: 0x1a1c20, roughness: 1, flatShading: true });
    const wall = new THREE.Mesh(new THREE.IcosahedronGeometry(14, 2), rock); wall.material.side = THREE.BackSide;
    const wp = wall.geometry.attributes.position; for (let i = 0; i < wp.count; i++) { const k = 0.85 + Math.random() * 0.3; wp.setXYZ(i, wp.getX(i) * k, wp.getY(i) * k * 0.55, wp.getZ(i) * k); }
    wall.geometry.computeVertexNormals(); wall.position.y = 3; scene.add(wall);
    for (let i = 0; i < 46; i++) { const h = 0.6 + Math.random() * 2.4, m = new THREE.Mesh(new THREE.ConeGeometry(0.12 + Math.random() * 0.3, h, 5), rock);
      const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 9; m.position.set(Math.cos(a) * r, 8.6 - h / 2 - Math.random() * 1.2, Math.sin(a) * r); m.rotation.x = Math.PI; scene.add(m); }
    // monitor wall: canvas textures (redrawn live)
    const screens = [];
    const mkScreen = (w, h, x, y, z, ry, kind) => { const c = document.createElement("canvas"); c.width = 512; c.height = Math.round(512 * h / w);
      const tex = new THREE.CanvasTexture(c); const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex }));
      m.position.set(x, y, z); m.rotation.y = ry; scene.add(m);
      const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.12, h + 0.12, 0.08), new THREE.MeshStandardMaterial({ color: 0x0a0c10, metalness: 0.8, roughness: 0.4 }));
      frame.position.copy(m.position); frame.rotation.y = ry; frame.translateZ(-0.05); scene.add(frame);
      screens.push({ c, g: c.getContext("2d"), tex, kind }); };
    mkScreen(3.2, 1.8, 0, 2.2, -4.4, 0, "main");
    mkScreen(1.6, 1.0, -2.55, 2.5, -3.85, 0.55, "text"); mkScreen(1.6, 1.0, 2.55, 2.5, -3.85, -0.55, "map");
    mkScreen(1.4, 0.8, -2.4, 1.35, -3.95, 0.55, "bars"); mkScreen(1.4, 0.8, 2.4, 1.35, -3.95, -0.55, "text");
    const desk = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.12, 1), new THREE.MeshStandardMaterial({ color: 0x111419, metalness: 0.6, roughness: 0.5 }));
    desk.position.set(0, 0.95, -3.1); scene.add(desk);
    const chair = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.3, 0.9, 12), new THREE.MeshStandardMaterial({ color: 0x0c0d10 })); chair.position.set(0, 0.7, -1.9); scene.add(chair);
    // the car, under a sheet (low lumpy shape, no badge, no specific design)
    const sheetG = new THREE.SphereGeometry(1, 40, 20); const sp = sheetG.attributes.position;
    for (let i = 0; i < sp.count; i++) { let x = sp.getX(i), y = sp.getY(i), z = sp.getZ(i); y = Math.max(y, -0.05); const bump = Math.sin(x * 7 + z * 3) * 0.03 + Math.sin(z * 11) * 0.02; sp.setXYZ(i, x * 2.4, y * (0.55 - 0.15 * Math.abs(x)) + bump, z * 1.1); }
    sheetG.computeVertexNormals();
    const car = new THREE.Mesh(sheetG, new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.95 })); car.position.set(3.9, 0.05, -0.2); car.rotation.y = -1.0; scene.add(car);
    // skylight rain
    const N = 900, rp = new Float32Array(N * 3); for (let i = 0; i < N; i++) { rp[i * 3] = -2 + (Math.random() - 0.5) * 3; rp[i * 3 + 1] = Math.random() * 8.5; rp[i * 3 + 2] = 1 + (Math.random() - 0.5) * 3; }
    const rg = new THREE.BufferGeometry(); rg.setAttribute("position", new THREE.BufferAttribute(rp, 3));
    const rain = new THREE.Points(rg, new THREE.PointsMaterial({ color: 0xaac4e0, size: 0.035, transparent: true, opacity: 0.7 })); scene.add(rain);
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.3, 1.5, 32), new THREE.MeshBasicMaterial({ color: col(C), transparent: true, opacity: 0.25, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(-2, 0.02, 1); scene.add(ring);
    // controls: drag to orbit, pinch/wheel to zoom
    let yaw = 0.35, pitch = 0.22, dist = innerWidth < innerHeight ? 11 : 7.5, drag = null, pinch = 0;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    cv.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); };
    cv.onpointermove = (e) => { if (!drag) return; yaw -= (e.clientX - drag.x) * 0.006; pitch = Math.max(-0.05, Math.min(0.9, pitch + (e.clientY - drag.y) * 0.004)); drag = { x: e.clientX, y: e.clientY }; };
    cv.onpointerup = cv.onpointercancel = () => { drag = null; };
    cv.onwheel = (e) => { e.preventDefault(); dist = Math.max(3.5, Math.min(14, dist + e.deltaY * 0.01)); };
    cv.ontouchmove = (e) => { if (e.touches.length === 2) { const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); if (pinch) dist = Math.max(3.5, Math.min(14, dist - (d - pinch) * 0.02)); pinch = d; } };
    cv.ontouchend = () => { pinch = 0; };
    const ink = `rgb(${C.map((v) => Math.round(v * 255)).join(",")})`, amb = `rgb(${A.map((v) => Math.round(v * 255)).join(",")})`;
    const lines = [() => "SYS " + new Date().toTimeString().slice(0, 8), () => "LVL " + myLevel() + " · XP " + xpState().total, () => "WX " + (wxData && wxData.current ? Math.round(wxData.current.temperature_2m) + "°" : "--"), () => "NIGHT WATCH ACTIVE", () => "SIGNAL " + (navigator.onLine ? "CLEAR" : "LOCAL")];
    const draw = (S, t) => { const g = S.g, w = S.c.width, h = S.c.height; g.fillStyle = "#03060a"; g.fillRect(0, 0, w, h); g.strokeStyle = ink; g.fillStyle = ink; g.lineWidth = 2;
      if (S.kind === "main") { g.globalAlpha = 0.25; for (let x = 0; x < w; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); } g.globalAlpha = 1;
        g.beginPath(); for (let x = 0; x < w; x += 4) { const y = h / 2 + Math.sin(x / 30 + t * 2) * 40 * Math.sin(t + x / 200); x ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke();
        g.font = "bold 34px monospace"; g.fillText($("cave-title").textContent, 20, 46); g.fillStyle = amb; g.font = "22px monospace"; g.fillText(new Date().toTimeString().slice(0, 8), w - 150, 40); }
      else if (S.kind === "text") { g.font = "26px monospace"; lines.forEach((f, i) => { g.globalAlpha = (Math.floor(t * 2) + i) % 5 === 0 ? 0.5 : 1; g.fillText(f(), 18, 50 + i * 54); }); g.globalAlpha = 1; }
      else if (S.kind === "bars") { for (let i = 0; i < 12; i++) { const v = 0.3 + 0.6 * Math.abs(Math.sin(t * 1.5 + i)); g.fillRect(20 + i * 40, h - 20 - v * (h - 50), 26, v * (h - 50)); } }
      else { g.beginPath(); g.arc(w / 2, h / 2, h * 0.4, 0, 7); g.stroke(); g.beginPath(); g.arc(w / 2, h / 2, h * 0.2, 0, 7); g.stroke(); const a = t * 1.4; g.beginPath(); g.moveTo(w / 2, h / 2); g.lineTo(w / 2 + Math.cos(a) * h * 0.4, h / 2 + Math.sin(a) * h * 0.4); g.stroke(); g.fillStyle = amb; g.beginPath(); g.arc(w / 2 + 50, h / 2 - 30, 7, 0, 7); g.fill(); }
      S.tex.needsUpdate = true; };
    const size = () => { const w = innerWidth, h = innerHeight; R.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); };
    size(); addEventListener("resize", size);
    let last = 0, alive = true;
    const loop = (ms) => { if (!alive) return; requestAnimationFrame(loop); const t = ms / 1000;
      if (!drag && !still) yaw += 0.0012;
      cam.position.set(Math.sin(yaw) * dist * Math.cos(pitch), 1.6 + Math.sin(pitch) * dist, Math.cos(yaw) * dist * Math.cos(pitch) - 1); cam.lookAt(0, 1.6, -2);
      if (!still) { const p = rg.attributes.position; for (let i = 0; i < N; i++) { let y = p.getY(i) - 0.12; if (y < 0) y = 8.5; p.setY(i, y); } p.needsUpdate = true; key.intensity = 28 + Math.sin(t * 3) * 2; }
      if (t - last > 0.25) { last = t; screens.forEach((S) => draw(S, t)); }
      R.render(scene, cam); };
    requestAnimationFrame(loop);
    caveRun = () => { alive = false; removeEventListener("resize", size); R.dispose(); scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } }); };
  }
  function closeCave() { const box = $("cave"); if (caveRun) caveRun(); caveRun = null; if (box) box.hidden = true; document.body.classList.remove("cave-open"); }
  async function openCityMap() {
    const host = $("city-map"), note = $("cm-note");
    if (!host) return;
    const loc = DEMO ? { name: "Your city", lat: 26.56, lon: -81.87 } : getLoc();
    if (!loc) { note.textContent = "Set your weather location above first. The map centres on it."; return; }
    note.textContent = "Loading the map…";
    try { await loadLeaflet(); } catch (_) { note.textContent = "Couldn't load the map. Check your internet."; return; }
    if (!cityMap) {
      cityMap = L.map(host, { zoomControl: false, attributionControl: true }).setView([loc.lat, loc.lon], 12);
      if (DEMO) {
        // preview only: draw a fake street grid instead of real tiles
        const G = L.GridLayer.extend({ createTile(c) { const t = document.createElement("canvas"); t.width = t.height = 256; const x = t.getContext("2d"); x.fillStyle = "#0e1013"; x.fillRect(0, 0, 256, 256); x.strokeStyle = "rgba(150,160,175,0.35)"; let s = (c.x * 73856093) ^ (c.y * 19349663); const r = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); for (let i = 0; i < 9; i++) { x.lineWidth = r() < 0.25 ? 3 : 1; x.beginPath(); const v = r() * 256; if (r() < 0.5) { x.moveTo(v, 0); x.lineTo(v + (r() - 0.5) * 40, 256); } else { x.moveTo(0, v); x.lineTo(256, v + (r() - 0.5) * 40); } x.stroke(); } x.fillStyle = "rgba(40,60,80,0.5)"; if (r() < 0.3) x.fillRect(r() * 200, r() * 200, 60, 40); return t; } });
        new G().addTo(cityMap);
      } else {
        L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", { maxZoom: 18, subdomains: "abcd",
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>' }).addTo(cityMap);
      }
      cityMap.on("click", (e) => { pendingPin = e.latlng; $("cm-form").hidden = false; $("cm-name").focus(); });
      $("cm-form").onsubmit = (e) => {
        e.preventDefault();
        const name = $("cm-name").value.trim().slice(0, 30);
        if (!name || !pendingPin) return;
        const P = getPins(); P.push({ name, lat: +pendingPin.lat.toFixed(4), lon: +pendingPin.lng.toFixed(4) }); saveJ("map_pins", P.slice(-20));
        $("cm-name").value = ""; $("cm-form").hidden = true; pendingPin = null; drawPins(loc); blip("done");
      };
      $("cm-cancel").onclick = () => { $("cm-form").hidden = true; pendingPin = null; };
    }
    host.hidden = false; setTimeout(() => cityMap.invalidateSize(), 50);
    drawPins(loc);
    note.textContent = "Tap the map to pin a favourite spot. Pins stay on this phone.";
    $("cm-open").hidden = true;
  }

  // Alfred's handwritten note under the main screen (Batman themes only).
  function alfredLine() {
    const now = new Date(), h = now.getHours(), D = dailyState(), left = D.chores.filter((c) => !c.done).length;
    const ate = (loadJ("meals", {})[dayKey()] || 0) > 0, time = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if (h >= 23 || h < 4) return pick(["It's " + time + ". Even this city sleeps eventually. Bed, please.", "Still up at " + time + "? I'll keep the lights on, but not for much longer.", "The night will still be here tomorrow. You need rest more than it needs you."]);
    if (h >= 4 && h < 11) return ate ? "Morning. Breakfast done, good. Now, the list." : "Morning. Water first, then something to eat, then the world.";
    if (!ate && h >= 13) return "Have you eaten today? I'd feel better if you had. Tell me when you have.";
    if (left) return left + " small job" + (left > 1 ? "s" : "") + " left around the house. I've seen you handle far worse.";
    if (!D.done) return "Today's challenge is still waiting: " + CHALLENGES[D.ch].t.toLowerCase() + ".";
    return pick(["Everything's in order. Well done. Truly.", "All done for today. I'm rather proud, if you don't mind me saying."]);
  }
  let alfredText = "", alfredAt = 0;
  function renderAlfred() {
    const el = $("alfred-note"); if (!el) return;
    if (!isAlfred()) { el.hidden = true; return; }
    if (!alfredText || Date.now() - alfredAt > 10 * 60e3) { alfredText = alfredLine(); alfredAt = Date.now(); }
    el.hidden = false;
    el.querySelector("span").textContent = alfredText;
  }
  // v1.026: rain in Red Rain follows the real weather (Open-Meteo weather codes).
  function setRainLevel(force) {
    const code = force != null ? force : wxData && wxData.current ? Number(wxData.current.weather_code) : -1;
    let lvl = "mid";
    if (code >= 0 && code <= 2) lvl = "none";
    else if (code === 3 || code === 45 || code === 48) lvl = "mist";
    else if ((code >= 51 && code <= 57) || code === 61 || code === 80) lvl = "light";
    else if ((code >= 63 && code <= 67) || code === 81 || code === 82 || code >= 95) lvl = "heavy";
    else if (code >= 71 && code <= 86) lvl = "snow";
    document.documentElement.dataset.rain = lvl;
  }
  function initThemesAndWidget() {
    applyTheme(currentTheme());
    renderAlfred(); setInterval(renderAlfred, 60e3);
    initCipher(); initJournal(); initModeSw();
    const cmo = $("cm-open"); if (cmo) cmo.onclick = openCityMap;
    const cvo = $("cave-open"); if (cvo) cvo.onclick = openCave;
    const cvc = $("cave-close"); if (cvc) cvc.onclick = closeCave;
    // v1.026: offline support (app files only; never sign-ins or live data)
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
    const net = () => { document.documentElement.classList.toggle("offline", !navigator.onLine); if (!navigator.onLine) toast(isAlfred() ? "No signal. The computer's running on local systems." : "No signal. Lists, chores, XP and themes still work."); };
    window.addEventListener("offline", net); window.addEventListener("online", () => { document.documentElement.classList.remove("offline"); toast("Back online."); });
    if (!navigator.onLine) net();
    setTimeout(() => { try { if (!wxData && (DEMO || getLoc())) loadWeather().catch(() => {}); } catch (_) {} }, 3500);
    const an = $("alfred-note"); if (an) an.onclick = () => { alfredText = ""; renderAlfred(); say(alfredText); };
    setInterval(() => { const lt = $("ls-time"); if (lt && document.documentElement.dataset.theme === "noir" && !document.hidden) lt.textContent = new Date().toTimeString().slice(0, 8); }, 1000);
    setInterval(() => { const ck = $("bc-clock"); if (ck && document.documentElement.dataset.theme === "bat" && !document.hidden) ck.textContent = new Date().toTimeString().slice(0, 5); }, 1000);
    const c = $("widget-copy"), s = $("widget-send");
    if (c) c.onclick = copyWidgetCode;
    if (s) s.onclick = sendToWidget;
  }
  function renderV24Lab() { renderThemes(); renderWidgetMock(); loadWidgetCode(); renderCipher(); renderJournal(); }

  function holo(spec) {
    const host = $("holo");
    if (!host) return;
    clearTimeout(holoTimer);
    const rows = (spec.rows || []).map(([k, v, cls]) =>
      '<div class="holo-row ' + (cls || "") + '"><span>' + esc(k) + '</span><b>' + esc(v) + '</b></div>').join("");
    host.className = "holo " + (spec.tone || "");
    host.innerHTML =
      '<div class="holo-card">' +
        '<div class="holo-head"><span class="holo-kicker">' + esc(spec.kicker || ({ bat: "BATCOMPUTER", noir: "CASE FILE" }[document.documentElement.dataset.theme] || "JARVIS")) + '</span>' +
          '<button class="holo-x" aria-label="Close">✕</button></div>' +
        (spec.img ? '<div class="holo-img" style="background-image:url(\'' + safeImg(spec.img) + '\')"></div>' : "") +
        (spec.big ? '<p class="holo-big">' + esc(spec.big) + '</p>' : "") +
        (spec.sub ? '<p class="holo-sub">' + esc(spec.sub) + '</p>' : "") +
        rows +
        (spec.choices ? '<div class="holo-choices">' + spec.choices.map((c, i) => '<button class="holo-choice' + (c.ghost ? " ghost" : "") + '" data-i="' + i + '">' + esc(c.label) + '</button>').join("") + '</div>' : "") +
        (spec.open ? '<button class="holo-open">' + esc(spec.openText || ("OPEN " + (spec.openLabel || ""))) + ' ›</button>' : "") +
        '<div class="holo-scan"></div>' +
      '</div>';
    host.hidden = false;
    document.body.classList.add("holo-on");
    void host.offsetWidth;
    host.classList.add("show");
    host.querySelector(".holo-x").onclick = closeHolo;
    if (spec.open) host.querySelector(".holo-open").onclick = () => { closeHolo(); spec.open(); };
    if (spec.choices) host.querySelectorAll(".holo-choice").forEach((b) => { b.onclick = () => { closeHolo(); spec.choices[+b.dataset.i].pick(); }; });
    if (!DEMO) holoTimer = setTimeout(closeHolo, spec.stay || 12000);
  }
  function closeHolo() {
    if (popQueue.length) setTimeout(flushPops, 500);
    const host = $("holo"); if (!host || host.hidden) return;
    host.classList.remove("show");
    document.body.classList.remove("holo-on");
    setTimeout(() => { host.hidden = true; }, 350);
  }
  // On the Jarvis screen, answers float up as a panel. Elsewhere, jump to the tab like before.
  function showOrGo(spec, go) {
    if (currentTab === "jarvis") holo(Object.assign({ open: go }, spec));
    else go();
  }

  // ---------- Status readout ----------
  function statusReport() {
    const accts = getAccounts();
    const L = getLists();
    const up = Math.floor((Date.now() - BOOT_TIME) / 1000);
    const v = pickVoice();
    const rows = [
      ["NETWORK", navigator.onLine ? "ONLINE" : "OFFLINE", navigator.onLine ? "ok" : "bad"],
      ["AUDIO LINK · SPOTIFY", (connected || DEMO) ? "CONNECTED" : "STANDBY", (connected || DEMO) ? "ok" : "warn"],
      ["COMBAT INTEL · APEX", apexReady() ? (accts.length ? accts.length + " PILOT" + (accts.length > 1 ? "S" : "") : "ONLINE") : "NO KEY", apexReady() ? "ok" : "warn"],
      ["SHOP · GUMROAD", (DEMO || GUMROAD_TOKEN) ? "CONNECTED" : "NOT SET UP", (DEMO || GUMROAD_TOKEN) ? "ok" : ""],
      ["WEATHER SENSORS", (DEMO || getLoc()) ? "ONLINE" : "NO LOCATION", (DEMO || getLoc()) ? "ok" : "warn"],
      ["VOICE MODULE", v ? v.name.toUpperCase() : "DEFAULT", "ok"],
      ["MEMORY BANKS", L.todo.filter((t) => !t.done).length + " TASKS · " + L.notes.length + " NOTES", "ok"],
      ["UPTIME", Math.floor(up / 60) + "m " + (up % 60) + "s", ""],
      ["BUILD", "v" + verLabel(), ""],
    ];
    const issues = rows.filter((r) => r[2] === "warn" || r[2] === "bad").length;
    holo({ kicker: "SYSTEM DIAGNOSTICS", big: issues ? issues + " SYSTEM" + (issues > 1 ? "S" : "") + " ON STANDBY" : "ALL SYSTEMS NOMINAL", tone: issues ? "amber" : "", rows, stay: 15000 });
    say(issues ? "Diagnostics complete. Everything works, but " + issues + " system" + (issues > 1 ? "s are" : " is") + " on standby. Details are on screen."
               : quip("Diagnostics complete. All systems nominal.", ["Diagnostics complete. All systems nominal. Which is more than can be said for most mornings.", "All systems nominal. I'm doing splendidly, thank you for asking.", "Everything's running perfectly. I checked twice, out of pride."]));
  }

  // ---------- Threat alerts (red frame) ----------
  function threatList() {
    const out = [];
    for (const a of wxAlerts || []) out.push({ id: "wx:" + a.event + ":" + (a.expires || a.ends || ""), title: a.event.toUpperCase(), sub: a.headline || "Weather alert in your area", go: () => switchTab("today") });
    // stronger local weather warnings (from the forecast, even without an official alert)
    if (wxData && wxData.current && !(wxAlerts || []).length) {
      const c = wxData.current, hr = wxData.hourly || {}, now = Date.now();
      const nextH = (hr.time || []).map((t, i) => ({ t: new Date(t).getTime(), code: hr.weather_code[i], rain: (hr.precipitation_probability || [])[i] || 0 })).filter((x) => x.t >= now - 3600e3 && x.t <= now + 6 * 3600e3);
      const storm = nextH.find((x) => x.code >= 95);
      const heavy = nextH.find((x) => x.rain >= 80 || [65, 82].includes(x.code));
      if (storm) out.push({ id: "storm:" + dayKey() + ":" + new Date(storm.t).getHours(), title: "THUNDERSTORMS LIKELY", sub: "Storms expected around " + new Date(storm.t).toLocaleTimeString([], { hour: "numeric" }) + ". Lightning risk.", go: () => switchTab("today") });
      if (c.wind_gusts_10m >= 40) out.push({ id: "wind:" + dayKey(), title: "HIGH WINDS", sub: "Gusts up to " + Math.round(c.wind_gusts_10m) + " mph right now.", go: () => switchTab("today") });
      if (heavy && !storm) out.push({ id: "rain:" + dayKey() + ":" + new Date(heavy.t).getHours(), title: "HEAVY RAIN AHEAD", sub: heavy.rain + "% chance around " + new Date(heavy.t).toLocaleTimeString([], { hour: "numeric" }) + ".", go: () => switchTab("today") });
    }
    const sp = latestPatch();
    if (sp && Date.now() - sp.at < 2 * 86400e3) out.push({ id: "steam:" + (sp.link || sp.title), title: "NEW APEX PATCH", sub: sp.title, go: () => { switchTab("apex"); switchApexPane("news"); } });
    else {
      const patch = (news.gaming || []).find((it) => /apex/i.test(it.title) && /patch|update|notes|nerf|buff/i.test(it.title) && Date.now() - it.at < 2 * 86400e3);
      if (patch) out.push({ id: "patch:" + patch.link, title: "NEW APEX PATCH", sub: patch.title, go: () => openLink(patch.link) });
    }
    out.push(...bigGamingNews());
    return out;
  }
  function checkThreats() {
    const seen = JSON.parse(localStorage.getItem("threats_seen") || "[]");
    const t = threatList().find((x) => DEMO || !seen.includes(x.id));
    const bar = $("threat");
    if (!t || !bar) return;
    const ping = t.tone === "news";
    document.body.classList.toggle("threat", !ping);
    bar.classList.toggle("ping", ping);
    bar.querySelector(".threat-icon").textContent = ping ? "◉" : "⚠";
    bar.hidden = false;
    $("threat-title").textContent = (ping ? "PING · " : "ALERT · ") + t.title;
    $("threat-sub").textContent = t.sub;
    blip(ping ? "tap" : "error");
    const dismiss = () => {
      document.body.classList.remove("threat"); bar.hidden = true;
      if (!DEMO) { seen.push(t.id); localStorage.setItem("threats_seen", JSON.stringify(seen.slice(-30))); }
    };
    $("threat-x").onclick = (e) => { e.stopPropagation(); dismiss(); };
    bar.onclick = () => { dismiss(); t.go(); };
  }

  // ---------- Apex mission briefing ----------
  async function missionBriefing() {
    if (!apexReady()) { say("I can't brief you without Apex intel. Paste your Apex key in the Apex tab first."); return; }
    if (!apexData || Date.now() - apexFetchedAt > 5 * 60 * 1000) await loadApex();
    const rk = apexData && apexData.ranked;
    const rows = [], spoken = ["Mission briefing."];
    let img = "";
    if (rk && rk.current) {
      img = rk.current.asset || "";
      rows.push(["RANKED MAP", rk.current.map + " · " + formatLeft(secsLeft(rk.current)).replace(" left", "")]);
      if (rk.next && rk.next.map) rows.push(["NEXT ROTATION", rk.next.map]);
      spoken.push("Ranked is on " + rk.current.map + " for " + spokenLeft(secsLeft(rk.current)) + (rk.next && rk.next.map ? ", then " + rk.next.map : "") + ".");
    }
    const accts = getAccounts();
    if (accts.length) {
      const acct = accts[activeAcct] || accts[0];
      try {
        const d = await fetchStats(acct);
        const r = (d.global && d.global.rank) || {};
        const dd = dayDelta(acct, d);
        if (r.rankName) {
          const tier = r.rankName + (r.rankDiv && !/master|predator/i.test(r.rankName) ? " " + r.rankDiv : "");
          rows.push(["PILOT", acct.name + " · " + tier]);
          rows.push(["RP", (r.rankScore || 0).toLocaleString() + (dd && dd.rp ? "  (" + (dd.rp > 0 ? "+" : "") + dd.rp + " today)" : ""), dd && dd.rp < 0 ? "bad" : dd && dd.rp > 0 ? "ok" : ""]);
          spoken.push("You're " + tier + " with " + (r.rankScore || 0).toLocaleString() + " RP" + (dd && dd.rp ? (dd.rp > 0 ? ", up " : ", down ") + Math.abs(dd.rp) + " today" : "") + ".");
        }
      } catch (_) { rows.push(["PILOT", "stats unavailable", "warn"]); }
    }
    try {
      const overall = await loadServers();
      if (overall) {
        rows.push(["SERVERS", overall === "up" ? "ALL UP" : overall === "slow" ? "SOME SLOW" : "ISSUES", overall === "up" ? "ok" : overall === "slow" ? "warn" : "bad"]);
        spoken.push(overall === "up" ? "Servers are up." : overall === "slow" ? "Some servers are slow, so expect a bit of lag." : "Some servers are down. You may want to wait.");
      }
    } catch (_) {}
    spoken.push(["Good luck out there.", "Try not to hot drop. Or do, I'm not your coach.", "Do come back with more RP than you left with."][Math.floor(Math.random() * 3)]);
    holo({ kicker: "MISSION BRIEFING · RANKED", img, big: rk && rk.current ? rk.current.map.toUpperCase() : "RANKED", rows, stay: 20000, open: () => { switchTab("apex"); switchApexPane("maps"); }, openLabel: "APEX" });
    say(spoken.join(" "));
  }

  function demoStates() {
    if (!DEMO) return;
    if (location.hash === "#holo-weather") { setTimeout(() => run("what's the weather"), 300); return; }
    if (location.hash === "#learn" || location.hash === "#learn-report") {
      const h = new Date().getHours(), log = [], now = Date.now();
      const add = (t, type, n, dh) => { for (let i = 0; i < n; i++) log.push({ t, k: normalize(t), type, h: (h + dh + 24) % 24, w: new Date().getDay(), at: now - i * 86400e3 }); };
      add("Gym protocol", "protocol", 6, 0); add("Mission briefing", "mission", 5, 1); add("What's the weather?", "weather", 4, 0); add("Play Chill Vibes", "playlist", 3, -6);
      saveJ("learn_log", log); saveJ("learn_alias", { "launch the gym thing": "Gym protocol", "hows the lobby": "Who's online?" });
      setTimeout(() => { renderSuggestions(); if (location.hash === "#learn-report") run("what have you learned"); }, 300); return; }
    if (location.hash === "#lab" || location.hash === "#lab-week" || location.hash === "#lab-focus") {
      if (!getHabits().length) { const mk = (n, pat) => { const days = {}; pat.forEach((on, i) => { if (on) { const d = new Date(); d.setDate(d.getDate() - i); days[dayKey(d)] = true; } }); return { id: n, name: n, days }; };
        saveHabits([mk("Gym", [1,1,1,0,1,1,0]), mk("Water", [1,1,1,1,1,1,1]), mk("Sleep by 12", [0,1,0,1,1,0,0]), mk("Stretch", [1,0,0,0,0,0,0])]); }
      const ex = [{ rp: 135, habits: ["Gym", "Water"], todos: 2, focus: 25, music: ["Gym"], cmds: 14 }, { rp: -40, habits: ["Water", "Sleep by 12"], todos: 1, music: ["Chill Vibes"], cmds: 9 },
        { rp: 210, habits: ["Gym", "Water"], focus: 50, cmds: 11 }, { habits: ["Water", "Sleep by 12"], todos: 3, cmds: 6 }];
      const L = {}; ex.forEach((e, i) => { const d = new Date(); d.setDate(d.getDate() - i); L[dayKey(d)] = e; }); saveJ("mission_log", L);
      if (location.hash === "#lab-focus") { localStorage.setItem("focus_at", String(Date.now() + 17 * 60000 + 42000)); localStorage.setItem("focus_len", "25"); }
      setTimeout(() => { switchTab("lab"); if (location.hash === "#lab-week") weeklyReport(); if (location.hash === "#lab-focus") { armFocus(); document.querySelector(".lab-card.focus").scrollIntoView({ block: "center" }); } }, 300); return; }
    if (location.hash === "#apex-timeline") { saveJ("fav_maps", ["Olympus", "E-District"]); setTimeout(() => { switchTab("apex"); switchApexPane("maps"); setTimeout(() => $("map-timeline").scrollIntoView({ block: "center" }), 600); }, 300); return; }
    if (location.hash === "#notebook" || location.hash === "#mood-proud" || location.hash === "#mood-concern") {
      const now = Date.now(), log = [];
      const add = (t, type, n, h, w) => { for (let i = 0; i < n; i++) log.push({ t, k: normalize(t), type, h, w, at: now - i * 86400e3 }); };
      add("Mission briefing", "mission", 5, 21, 4); add("Skip", "next", 9, 22, 4); add("I went to the gym", "habit", 4, 18, 2); add("Gym protocol", "protocol", 4, 22, 1);
      saveJ("learn_log", log); saveJ("learn_alias", { "launch the gym thing": "Gym protocol", "hows the lobby": "Who's online?", "hype mode": "Game time" });
      const mk = (n, pat) => { const days = {}; pat.forEach((on, i) => { if (on) { const d = new Date(); d.setDate(d.getDate() - i); days[dayKey(d)] = true; } }); return { id: n, name: n, days }; };
      if (location.hash === "#mood-concern") { saveHabits([mk("Gym", [0,0,1,0,0,0,0])]); saveLists({ todo: [{ id: String(now - 6 * 86400e3), text: "Clean room", done: false }, { id: String(now - 5 * 86400e3), text: "Email school", done: false }, { id: String(now - 4 * 86400e3), text: "Return package", done: false }], remind: [], notes: [] }); }
      else saveHabits([mk("Gym", [1,1,1,1,1,1,0]), mk("Water", [1,1,1,1,1,1,1])]);
      saveJ("mission_log", { [dayKey()]: { focus: 75, music: ["Gym"], rp: location.hash === "#mood-concern" ? -90 : 140 } });
      setTimeout(() => { applyMood(); if (location.hash === "#notebook") { switchTab("lab"); setTimeout(() => $("notebook").scrollIntoView({ block: "center" }), 100); } }, 300); return; }
    if (/^#(themes|widget|cipher|journal|citymap|cave|theme-(bat|noir|night|desert|jarvis))$/.test(location.hash)) {
      const h = location.hash.slice(1);
      saveJ("xp", { total: h === "themes" ? 720 : 1180, c: { chores: 24, challenges: 6 }, b: { first: dayKey(), ch1: dayKey() }, day: { date: dayKey(), xp: 65 } });
      const D = dailyState(); D.chores[0].done = true; saveDaily(D);
      if (h === "journal") { const k1 = dayKey(new Date(Date.now() - 864e5)); saveJ("mission_log", { [dayKey()]: { chores: 2, habits: ["Gym"], rp: 140, music: ["Gym"] }, [k1]: { chores: 3, challenge: "Win one ranked match", focus: 40, rp: -60 } }); saveJ("xp_hist", { [dayKey()]: 85, [k1]: 120 }); saveJ("mood_log", { [dayKey()]: 4, [k1]: 3 }); saveJ("meals", { [dayKey()]: 2 }); }
      if (h.startsWith("theme-")) { localStorage.setItem("theme", h.slice(6)); applyTheme(currentTheme()); }
      const rq = new URLSearchParams(location.search).get("rain"); if (rq) setTimeout(() => setRainLevel(+rq), 4000);
      fetchApex().catch(() => {});
      if (h === "cave") setTimeout(openCave, 600);
      if (h === "citymap") setTimeout(() => { switchTab("today"); setTimeout(() => { const c = $("citymap-card"); c.scrollIntoView({ block: "start" }); window.scrollBy(0, -90); openCityMap(); }, 300); }, 300);
      if (/^(themes|widget|cipher|journal)$/.test(h)) setTimeout(() => { switchTab("lab"); setTimeout(() => { const e = $({ themes: "theme-card", widget: "widget-card", cipher: "cipher-card", journal: "journal-card" }[h]); if (e) e.scrollIntoView({ block: "start" }); window.scrollBy(0, -90); }, 150); }, 300);
      return; }
    if (/^#(rank|reward-badge|reward-level|reward-perfect|breath|mind|countdowns|privacy|erase[123]|undo|lab23|quote-holo)$/.test(location.hash)) {
      const h = location.hash.slice(1), now = new Date();
      const B = {}; ["first", "ch1", "chore10", "streak3", "goal", "focus25", "breath1", "mood7", "stoic", "perfect", "early", "lvl5", "backup"].forEach((id) => { B[id] = dayKey(); });
      saveJ("xp", { total: 1180, c: { chores: 24, challenges: 6, goals: 4, focus: 140, breath: 3, mood: 7, quotes: 7, perfect: 1, todos: 12, habits: 18, early: 1, backups: 1 }, b: B, day: { date: dayKey(), xp: 65 } });
      saveJ("challenge_streak", 4);
      const M = {}; [4, 3, 5, 2, 4, 4].forEach((v, i) => { const d = new Date(); d.setDate(d.getDate() - (i + 1)); M[dayKey(d)] = v; }); saveJ("mood_log", M);
      const add = (n, name) => { const d = new Date(); d.setDate(d.getDate() + n); return { id: name, name, date: dayKey(d) }; };
      saveJ("countdowns", [add(3, "Mom's birthday"), add(0, "Payday"), add(23, "New Apex season"), add(48, "Trip to Orlando")]);
      saveLists({ todo: [{ id: "1", text: "Clean room", done: false }], remind: [], notes: [] });
      localStorage.setItem("backup_at", String(Date.now() - 3 * 86400e3));
      const go = (sel) => setTimeout(() => { switchTab("lab"); if (sel) setTimeout(() => { const e = document.querySelector(sel); if (e) e.scrollIntoView({ block: "start" }); window.scrollBy(0, -70); }, 120); }, 300);
      if (h === "rank" || h === "lab23") go();
      if (h === "mind") go("#mind-card");
      if (h === "countdowns") go(".cd-card");
      if (h === "privacy") go("#privacy-card");
      if (h === "reward-badge") setTimeout(() => { switchTab("lab"); rewardPop({ kind: "badge", B: BADGES.find((x) => x.id === "streak7") }); }, 300);
      if (h === "reward-level") setTimeout(() => { switchTab("lab"); rewardPop({ kind: "level", n: 6 }); }, 300);
      if (h === "reward-perfect") setTimeout(() => { switchTab("lab"); rewardPop({ kind: "perfect" }); }, 300);
      if (h === "breath") setTimeout(() => { startBreath(); const el = $("breath"); setTimeout(() => { el.dataset.phase = "in"; }, 50); }, 300);
      if (h === "quote-holo") setTimeout(() => run("give me a quote"), 300);
      if (h === "erase1") setTimeout(() => { switchTab("lab"); eraseStep1(); }, 300);
      if (h === "erase2") setTimeout(() => { switchTab("lab"); eraseStep2("all"); }, 300);
      if (h === "erase3") setTimeout(() => { switchTab("lab"); eraseStep3("all"); const f = document.querySelector(".g-hold-fill"); if (f) f.style.width = "62%"; }, 300);
      return; }
    if (location.hash === "#daily" || location.hash === "#daily-done" || location.hash === "#daily-holo") {
      saveJ("challenge_streak", 4);
      if (location.hash === "#daily-done") { const D = dailyState(); D.chores[0].done = true; D.chores[1].done = true; saveDaily(D); completeChallenge(); }
      setTimeout(() => { if (location.hash === "#daily-holo") run("what's my challenge"); else { switchTab("lab"); } }, 300); return; }
    if (location.hash === "#rp-chart" || location.hash === "#rp-holo") {
      saveJ("apex_accounts", [{ name: "DemoPilot", platform: "PC" }]);
      const H = {}; const vals = [10480, 10620, 10590, 10710, 10900, 10850, 10980, 11105, 11060, 11240]; vals.forEach((v, i) => { const d = new Date(); d.setDate(d.getDate() - (vals.length - 1 - i)); H[dayKey(d)] = v; });
      saveJ("rp_hist_demopilot_PC", H);
      setTimeout(() => { if (location.hash === "#rp-holo") run("how's my rp this week"); else { switchTab("apex"); switchApexPane("stats"); setTimeout(() => document.querySelector(".rp-chart") && document.querySelector(".rp-chart").scrollIntoView({ block: "center" }), 900); } }, 300); return; }
    if (location.hash === "#news-ping") { setTimeout(async () => { await loadTodayNews(); wxAlerts = []; wxData = null; steamNews = { at: Date.now(), items: [] }; news.gaming = [{ title: "The Game Awards 2026: every big announcement and trailer", link: "#", img: "", at: Date.now() - 2 * 3600e3 }]; checkThreats(); }, 300); return; }
    if (location.hash === "#steam") { setTimeout(() => { switchTab("apex"); switchApexPane("news"); }, 300); return; }
    if (location.hash === "#patch-holo") { setTimeout(() => run("any new patch notes"), 300); return; }
    if (location.hash === "#threat-steam") { setTimeout(() => { wxAlerts = []; loadSteamNews().then(checkThreats); }, 300); return; }
    if (location.hash === "#threat-storm") { setTimeout(async () => { await loadWeather(); wxAlerts = []; const h = wxData.hourly; const i = h.time.findIndex((t) => new Date(t).getTime() > Date.now()); if (i >= 0) h.weather_code[i + 1] = 95; checkThreats(); }, 300); return; }
    if (location.hash === "#teach") { setTimeout(() => run("fire up the hype stuff"), 300); return; }
    if (location.hash === "#goodnight") { setTimeout(() => run("goodnight jarvis"), 300); return; }
    if (location.hash === "#protocols") { setTimeout(() => { $("proto-btn").click(); }, 200); return; }
    if (location.hash === "#proto-run") { setTimeout(() => run("gym protocol"), 300); return; }
    if (location.hash === "#habits") {
      if (!getHabits().length) { const mk = (n, pat) => { const days = {}; pat.forEach((on, i) => { if (on) { const d = new Date(); d.setDate(d.getDate() - i); days[dayKey(d)] = true; } }); return { id: n, name: n, days }; };
        saveHabits([mk("Gym", [1,1,1,0,1,1,0]), mk("Water", [1,1,1,1,1,1,1]), mk("Sleep by 12", [0,1,0,1,1,0,0])]); }
      setTimeout(() => { switchTab("lists"); switchListPane("habits"); }, 200); return; }
    if (location.hash === "#squad") {
      if (!getSquad().length) saveSquad([{ name: "Ghost_Kid", platform: "PC" }, { name: "Valk Main", platform: "PS4" }, { name: "NoRevives", platform: "PC" }]);
      setSleep(0); setTimeout(() => { switchTab("apex"); switchApexPane("squad"); }, 200); return; }
    if (location.hash === "#sleep") { setSleep(30); setTimeout(() => switchTab("music"), 200); return; }
    if (location.hash === "#holo-status") { setTimeout(() => run("status report"), 300); return; }
    if (location.hash === "#holo-mission") { if (!getAccounts().length) localStorage.setItem("apex_accounts", JSON.stringify([{ name: "DemoPilot", platform: "PC" }])); setTimeout(() => run("mission briefing"), 300); return; }
    if (location.hash === "#threat") { setTimeout(() => loadWeather().then(checkThreats), 300); return; }
    const m = location.hash.match(/^#state-(listening|thinking|speaking)$/);
    if (!m) return;
    heardEl.textContent = "“play my gym playlist”";
    orbState(m[1]);
    if (m[1] === "speaking") { replyEl.textContent = "Right away. Playing Gym on shuffle."; orb.classList.add("word"); }
  }
  // Start-up sequence: system check, then "tap to engage" for a written greeting (no voice).
  function greeting() {
    const hr = new Date().getHours();
    return hr < 5 ? "Good evening" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
  }
  function boot() {
    const el = $("boot");
    if (!el) return;
    const hash = location.hash;
    const demoBoot = DEMO && /^#boot/.test(hash);
    if (!demoBoot && (sessionStorage.getItem("booted") || DEMO)) { el.style.display = "none"; return; }
    sessionStorage.setItem("booted", "1");
    const checks = [
      ["CORE PROCESSOR", "OK"], ["MEMORY BANKS", "OK"], ["VOICE MODULE · EN-GB", "OK"],
      ["AUDIO LINK · SPOTIFY", (DEMO || localStorage.getItem("refresh_token")) ? "OK" : "STANDBY"], ["WEATHER SENSORS", "OK"],
      ["NEWS UPLINK", "OK"], ["COMBAT INTEL · APEX", (DEMO || APEX_KEY) ? "OK" : "STANDBY"], ["SECURITY PROTOCOLS", "ENGAGED"],
    ];
    const log = $("boot-log"), pct = $("boot-pct"), bar = $("boot-bar"), clock = $("boot-clock"), hex = $("boot-hex");
    $("boot-greet").textContent = document.documentElement.dataset.theme === "noir" ? "BATMAN" : greeting().toUpperCase();
    $("boot-build").textContent = "// BUILD " + verLabel();
    const tick = setInterval(() => {
      const d = new Date();
      clock.textContent = d.toTimeString().slice(0, 8);
      hex.textContent = "0x" + Math.floor(Math.random() * 0xffff).toString(16).toUpperCase().padStart(4, "0") + " " + Math.floor(Math.random() * 0xffffffff).toString(16).toUpperCase().padStart(8, "0");
    }, 90);
    const total = 1300; const start = performance.now();
    function frame(now) {
      const k = Math.min(1, (now - start) / total);
      const v = Math.round(k * 100);
      pct.textContent = String(v).padStart(3, "0");
      bar.style.width = v + "%";
      if (k < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
    checks.forEach(([name, st], i) => setTimeout(() => {
      const li = document.createElement("li");
      li.innerHTML = "<span></span><b></b>";
      li.firstChild.textContent = name;
      li.lastChild.textContent = st;
      if (st !== "OK") li.lastChild.className = "warn";
      log.appendChild(li);
      while (log.children.length > 5) log.removeChild(log.firstChild);
    }, 75 + i * 150));
    let closed = false;
    function close() {
      if (closed) return; closed = true;
      clearInterval(tick);
      el.classList.add("done");
      setTimeout(() => { el.style.display = "none"; }, 350);
    }
    setTimeout(() => {
      el.classList.add("ready");
    }, total + 75);
    // Keep Engage visual only. Even an empty utterance can interrupt music on iOS.
    $("boot-engage").onclick = () => {
      setTimeout(() => showQuietly(greeting() + ", " + userName() + ". All systems are online." + (witOn() ? pick([" How can I help?", " What are we breaking today?", lateNight() ? " It's rather late, but I'm not judging." : " Shall we begin?"]) : " How can I help?")), 450);
      setTimeout(close, 300);
    };
    if (demoBoot && hash !== "#boot") return; // frozen preview states
    // No tap? Slip away quietly.
    setTimeout(() => { if (!closed) close(); }, total + 2500);
  }

  function startWave() {
  // ---------- Voice waveform ring (circular, like a film HUD) ----------
    (function waveRing() {
    const cv = $("wave"); if (!cv) return;
    const ctx = cv.getContext("2d");
    const N = 96, amps = new Float32Array(N), still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    let energy = 0.1, t = 0, burst = 0;
    new MutationObserver(() => { if (orb.classList.contains("word")) burst = 1; }).observe(orb, { attributes: true, attributeFilter: ["class"] });
    function target() {
      if (orb.classList.contains("speaking")) return 0.55;
      if (orb.classList.contains("listening")) return 0.38;
      if (orb.classList.contains("thinking")) return 0.25;
      return 0.1;
    }
    function frame() {
      requestAnimationFrame(frame);
      if (document.hidden || currentTab !== "jarvis") return;
      t += still ? 0 : 0.035;
      energy += (target() - energy) * 0.08;
      burst *= 0.9;
      const W = cv.width, cx = W / 2, scale = W / 200;
      ctx.clearRect(0, 0, W, W);
      const r0 = 49 * scale, maxLen = 22 * scale;
      const thinking = orb.classList.contains("thinking");
      ctx.lineCap = "round";
      const ink = themeRGB("--ink", "150,236,255"), c2 = themeRGB("--c2", "95,225,255");
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2 - Math.PI / 2;
        const n = Math.sin(i * 0.55 + t * 3.1) * 0.5 + Math.sin(i * 1.7 - t * 2.3) * 0.3 + Math.sin(i * 0.21 + t * 5.3) * 0.2;
        let v = Math.max(0.04, energy * (0.55 + 0.45 * n) + burst * 0.35 * Math.abs(Math.sin(i * 2.3 + t * 9)));
        if (thinking) v *= 0.4 + 0.6 * Math.max(0, Math.cos(a - t * 4));
        amps[i] += (v - amps[i]) * 0.35;
        const len = amps[i] * maxLen;
        const c = Math.cos(a), sn = Math.sin(a);
        ctx.strokeStyle = "rgba(" + ink + "," + (0.35 + amps[i] * 0.9).toFixed(2) + ")";
        ctx.lineWidth = 1.3 * scale;
        ctx.beginPath(); ctx.moveTo(cx + c * r0, cx + sn * r0); ctx.lineTo(cx + c * (r0 + len), cx + sn * (r0 + len)); ctx.stroke();
      }
      // smooth outline through the bar tips
      ctx.beginPath();
      for (let i = 0; i <= N; i++) {
        const k = i % N, a = (k / N) * Math.PI * 2 - Math.PI / 2, rr = r0 + amps[k] * maxLen + 2 * scale;
        const x = cx + Math.cos(a) * rr, y = cx + Math.sin(a) * rr;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.strokeStyle = "rgba(" + c2 + ",0.45)"; ctx.lineWidth = 0.8 * scale; ctx.stroke();
    }
    requestAnimationFrame(frame);
    // live readout on the orb's lower arc
    const rd = $("orb-read");
    const tick = () => {
      if (!rd || document.hidden) return;
      const d = new Date();
      rd.textContent = d.toLocaleDateString([], { weekday: "short" }).toUpperCase() + " " + d.getDate() + " " +
        d.toLocaleDateString([], { month: "short" }).toUpperCase() + " · " + d.toTimeString().slice(0, 8) +
        (wxData && wxData.current ? " · " + Math.round(wxData.current.temperature_2m) + "°" : "");
    };
    tick(); setInterval(tick, 1000);
  })();

  }
  async function init() {
    initIntel();
    boot();
    demoStates();
    if (!DEMO) setTimeout(() => Promise.all([getLoc() ? loadWeather().catch(() => {}) : null, loadSteamNews().catch(() => {}), loadTodayNews().catch(() => {})]).then(checkThreats).catch(() => {}), 2500);
    const hr = new Date().getHours();
    $("greet-time").textContent = (hr < 5 && witOn()) ? "Still up?" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
    const sl = $("sys-text"); if (sl) sl.textContent = homeLine();

    document.querySelectorAll(".tabbtn[data-tab]").forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
    document.querySelectorAll("[data-cmd]").forEach((b) => { b.onclick = () => run(b.dataset.cmd); });
    // Fast-forward / rewind buttons and tap-the-bar to jump.
    document.querySelectorAll("[data-seek]").forEach((b) => { const n = Number(b.dataset.seek); b.onclick = () => run(n > 0 ? "fast forward " + n + " seconds" : "rewind " + -n + " seconds"); });
    const hit = $("np-bar-hit");
    if (hit) hit.onclick = async (e) => {
      const st = lastState, dur = st && st.item && st.item.duration_ms;
      if (!dur) { toast(connected ? "Nothing's playing at the moment." : "Connect Spotify first."); return; }
      const r = hit.getBoundingClientRect(), frac = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      if (DEMO) { setPlayerUI(Object.assign({}, st, { progress_ms: frac * dur })); return; }
      try { await seekTo(0, frac * dur); blip("tap"); } catch (err) { toast(friendlyError(err)); }
    };
    document.querySelectorAll("[data-say]").forEach((b) => { b.onclick = () => run(b.dataset.say); });
    // Music background style: "cover" (sharp, slowly moving) or "blur" (backup)
    const applyBg = (style) => {
      document.body.classList.toggle("bg-cover", style === "cover");
      document.querySelectorAll("[data-bg]").forEach((b) => b.classList.toggle("active", b.dataset.bg === style));
      localStorage.setItem("bg_style", style);
    };
    applyBg(new URLSearchParams(location.search).get("bg") || localStorage.getItem("bg_style") || "cover");
    document.querySelectorAll("[data-bg]").forEach((b) => { b.onclick = () => applyBg(b.dataset.bg); });
    $("device-btn").onclick = () => showDeviceList();
    $("glance-music").onclick = (e) => {
      if (e.target.id === "gm-play") { run("toggle"); return; }
      switchTab("music");
    };
    $("glance-apex").onclick = () => { switchTab("apex"); switchApexPane("maps"); };
    $("help-btn").onclick = () => {
      const box = $("help-box");
      box.hidden = !box.hidden;
      $("help-btn").setAttribute("aria-expanded", String(!box.hidden));
    };
    // Keep "now playing" fresh while the app is open (every 10 seconds).
    setInterval(() => {
      if (connected && !document.hidden && (currentTab === "music" || currentTab === "jarvis")) refreshMusic();
    }, 10000);
    $("vol-slider").onchange = async (e) => {
      if (DEMO || !connected) return;
      try { await spotify("PUT", "/me/player/volume?volume_percent=" + e.target.value); } catch (err) { say(friendlyError(err)); }
    };
    initProtocols();
    initLab();
    initDaily();
    initV23();
    initThemesAndWidget();
    const vs = $("vol-slider"), setVolNeedle = () => { const n2 = $("dash-n2"); if (n2 && vs) n2.setAttribute("transform", "rotate(" + (-120 + 2.4 * Number(vs.value || 0)).toFixed(1) + " 232 80)"); };
    if (vs) { vs.addEventListener("input", setVolNeedle); vs.addEventListener("change", setVolNeedle); setVolNeedle(); }
    renderSuggestions();
    startWave();
    applyMood();
    (function afterBoot() { const b = $("boot"); if (b && b.style.display !== "none") { setTimeout(afterBoot, 300); return; } setTimeout(speakFirst, 500); setTimeout(checkNewSales, 4000); })();
    document.addEventListener("visibilitychange", () => { if (!document.hidden) setTimeout(checkNewSales, 1500); });
    armSleep();
    document.querySelectorAll("[data-sleep]").forEach((b) => { b.onclick = () => { const m = +b.dataset.sleep; setSleep(m); toast(m ? "Music stops in " + m + " minutes. Keep the app open." : "Sleep timer off."); }; });
    $("squad-form").onsubmit = (e) => {
      e.preventDefault();
      const n = $("squad-name").value.trim(); if (!n) return;
      const Q = getSquad().filter((f) => f.name.toLowerCase() !== n.toLowerCase()); Q.push({ name: n, platform: $("squad-plat").value }); saveSquad(Q);
      $("squad-name").value = ""; renderSquad();
    };
    $("login-btn").onclick = login;
    $("logout-btn").onclick = logout;
    orb.onclick = () => {
      // tapping while Jarvis is talking stops the speech (like interrupting)
      if (orb.classList.contains("speaking")) { try { speechSynthesis.cancel(); } catch (_) {} orbState(null); return; }
      blip("tap");
      startListening();
    };
    $("text-form").onsubmit = (e) => {
      e.preventDefault();
      const input = $("text-input");
      const text = input.value;
      input.value = "";
      input.blur();
      run(text);
    };

    initApex();
    initTodayAndLists();
    initAddSongs();

    if (DEMO) {
      // Preview mode: sample data, no accounts needed. #music / #apex / #ask pick what to show.
      setConnected(true);
      connected = false;
      $("login-box").hidden = true;
      setStatus("Preview", "ok");
      refreshMusic();
      const h = location.hash.slice(1);
      if (h === "music" || h === "apex") switchTab(h);
      if (h === "ai" || h.startsWith("ai-")) { aiTopic = h.slice(3) || "all"; switchTab("ai"); }
      if (h === "help") { $("help-box").hidden = false; }
      if (h === "today") { if (!localStorage.getItem("lists")) saveLists({ todo: [{ id: "b", text: "Buy groceries", done: false }, { id: "c", text: "Ranked grind", done: false }], remind: [{ id: "d", text: "Call mom", when: new Date(Date.now() - 600e3).toISOString().slice(0, 16), done: false }], notes: [] }); switchTab("today"); }
      if (h.startsWith("lists")) {
        if (!localStorage.getItem("lists")) saveLists({ todo: [{ id: "a", text: "Finish Jarvis setup", done: true }, { id: "b", text: "Buy groceries", done: false }, { id: "c", text: "Ranked grind with the squad", done: false }], remind: [{ id: "d", text: "Call mom", when: new Date(Date.now() - 600e3).toISOString().slice(0, 16), done: false }, { id: "e", text: "Pay phone bill", when: new Date(Date.now() + 86400e3).toISOString().slice(0, 16), done: false }], notes: [{ id: "f", text: "Gym at 6 tomorrow" }] });
        switchTab("lists"); if (h === "lists-remind") switchListPane("remind");
      }
      if (h === "music-devices") { switchTab("music"); showDeviceList(true); }
      if (h === "pladd-holo") setTimeout(() => { heardEl.textContent = "“Add goosebumps, Black Beatles and Caroline to Coding Vibe Mix”"; holo({ kicker: "PLAYLIST · CODING VIBE MIX", big: "+3 SONGS", rows: [["Goosebumps", "Travis Scott", "ok"], ["Black Beatles", "Rae Sremmurd", "ok"], ["Caroline", "Aminé", "ok"]], choices: [{ label: "Undo", ghost: true, pick: () => {} }] }); typeOut(replyEl, "Added 3 songs to Coding Vibe Mix. Say \"undo that\" if I got it wrong."); }, 300);
      if (h === "addsongs" || h === "addsongs-found" || h === "addsongs-done") setTimeout(async () => {
        switchTab("music"); await renderAddSongs();
        $("as-text").value = "goosebumps - Travis Scott\nBroccoli - DRAM\nBlack Beatles - Rae Sremmurd\nCaroline - Aminé\nSexy Magic - CA7RIEL & Paco Amoroso\nCome Down To Vice City - Heri Santana\nzzz unknown song";
        if (h !== "addsongs") { await asFind(); asFound[1].dupe = true; paintFound(); }
        if (h === "addsongs-done") await asAdd();
        setTimeout(() => $("addsongs").scrollIntoView({ block: "start" }), 100);
      }, 300);
      if (h.startsWith("apex-")) {
        if (!getAccounts().length) setAccounts([{ name: "DemoPilot", platform: "PC" }, { name: "Account 2", platform: "PC" }]);
        switchTab("apex"); switchApexPane(h.slice(5));
      }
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

    let token = null, waiting = false;
    try { token = await getToken(); }
    catch (e) { waiting = !e.signedOut && !!localStorage.getItem("refresh_token"); }
    if (waiting) {
      // Still signed in, just no signal. Pick up again when it returns.
      setConnected(true);
      setStatus("Spotify is waiting for signal");
      window.addEventListener("online", () => { getToken().then((t) => { if (t) { setStatus("Spotify connected", "ok"); refreshMusic(); } }).catch(() => {}); });
      handleShortcut();
      return;
    }
    if (!token) {
      setConnected(false);
      if (!statusEl.classList.contains("error")) setStatus("Spotify not connected");
      if (/addsongs=/.test(location.search)) { try { sessionStorage.setItem("pending_songs", location.search); } catch (_) {} history.replaceState({}, "", location.pathname); setTimeout(() => toast("Connect Spotify first. I'll show the songs right after."), 800); }
      handleShortcut();
      return;
    }
    setConnected(true);
    setStatus("Spotify connected", "ok");
    getPlaylists().catch(() => {}); // warm up the playlist list
    refreshMusic();
    handleShortcut();
    handleSongLink().catch((e) => toast(friendlyError(e)));
  }

  // Ask the phone not to clear Jarvis's saved data when it's short on space.
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (_) {}
  checkForUpdate();
  init();
})();
