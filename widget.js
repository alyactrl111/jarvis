// Jarvis home screen widget, for the free Scriptable app on iPhone.
// How it works:
//  - Jarvis's "Send to widget" button opens this script with today's XP and
//    chores. It saves them in Scriptable's own folder on this phone.
//  - The widget reads that file, and asks apexlegendsstatus.com for the map
//    rotation (the only thing it fetches). Nothing else leaves the phone.
//  - Your Apex key is kept in the iPhone Keychain, never in this code.
// Name this script "Jarvis" in Scriptable so the button can find it.

const APP_URL = "https://alyactrl111.github.io/jarvis/";
const fm = FileManager.local();
const FILE = fm.joinPath(fm.documentsDirectory(), "jarvis-widget.json");
const KEY = "jarvis_apex_key";

// ---- 1. Save anything Jarvis just sent ----
const q = args.queryParameters || {};
let D = {};
try { if (fm.fileExists(FILE)) D = JSON.parse(fm.readString(FILE)); } catch (e) { D = {}; }
if (q.d) {
  try {
    const n = JSON.parse(q.d);
    if (n && n.v === 1) { D = n; fm.writeString(FILE, JSON.stringify(D)); }
  } catch (e) {}
}
if (q.k && /^[\w-]{8,100}$/.test(q.k)) Keychain.set(KEY, q.k);

// ---- 2. Live Apex map (falls back to what Jarvis sent) ----
async function apexMap() {
  if (!Keychain.contains(KEY)) return null;
  try {
    const r = new Request("https://api.apexlegendsstatus.com/maprotation?version=2&auth=" + encodeURIComponent(Keychain.get(KEY)));
    r.timeoutInterval = 10;
    const j = await r.loadJSON();
    const br = j && j.battle_royale, rk = j && j.ranked;
    if (!br || !br.current) return null;
    return { now: br.current.map, end: br.current.end || 0, next: br.next && br.next.map, ranked: rk && rk.current && rk.current.map };
  } catch (e) { return null; }
}

// ---- 3. Draw the widget ----
const th = D.th || { name: "JARVIS", bg: "05070d", c: "4fd8ff", a: "ffb347" };
const BG = new Color("#" + th.bg), C1 = new Color("#" + th.c), C2 = new Color("#" + th.a);
const WHITE = new Color("#f1f3f6"), DIM = new Color("#f1f3f6", 0.6);
const mono = (s) => Font.boldMonospacedSystemFont(s);

function txt(stack, s, font, color, lines) {
  const t = stack.addText(String(s));
  t.font = font; t.textColor = color; t.lineLimit = lines || 1; t.minimumScaleFactor = 0.7;
  return t;
}
function bar(frac, w) {
  const dc = new DrawContext();
  dc.size = new Size(w, 6); dc.opaque = false; dc.respectScreenScale = true;
  const p1 = new Path(); p1.addRoundedRect(new Rect(0, 0, w, 6), 3, 3);
  dc.addPath(p1); dc.setFillColor(new Color("#ffffff", 0.12)); dc.fillPath();
  const p2 = new Path(); p2.addRoundedRect(new Rect(0, 0, Math.max(6, w * Math.min(1, frac)), 6), 3, 3);
  dc.addPath(p2); dc.setFillColor(C1); dc.fillPath();
  return dc.getImage();
}
function today() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

async function build() {
  const fam = config.widgetFamily || "medium";
  const live = await apexMap();
  const map = live || D.map || null;
  const fresh = D.date === today();
  const w = new ListWidget();
  w.backgroundColor = BG;
  const TID = th.id || "jarvis";
  if (TID === "noir") { const g = new LinearGradient(); g.colors = [new Color("#0d0f12"), new Color("#2a0a0c")]; g.locations = [0, 1]; w.backgroundGradient = g; }
  if (TID === "bat") { const g = new LinearGradient(); g.colors = [new Color("#13204a"), new Color("#070b18")]; g.locations = [0, 1]; w.backgroundGradient = g; }
  w.url = APP_URL;
  w.setPadding(12, 14, 12, 14);

  // top line: name + level
  const top = w.addStack(); top.centerAlignContent();
  if (TID === "bat") { top.backgroundColor = C1; top.setPadding(2, 6, 2, 6); txt(top, th.name, mono(11), new Color("#111111")); }
  else if (TID === "noir") { const f = new Font("Futura-CondensedExtraBold", 15); txt(top, "BATMAN", f, C1); }
  else txt(top, th.name, mono(11), C1);
  top.addSpacer();
  if (D.lvl) txt(top, (TID === "bat" ? " " : "") + "LVL " + D.lvl + (fam === "small" ? "" : " · " + String(D.rank || "").toUpperCase()), mono(11), C1);
  w.addSpacer(6);
  if (D.need) { const im = w.addImage(bar(D.into / D.need, fam === "small" ? 140 : 300)); im.imageSize = new Size(fam === "small" ? 140 : 300, 6); }
  w.addSpacer(8);

  const row = w.addStack(); row.layoutHorizontally(); row.topAlignContent();

  // left: today's chores
  if (fam !== "small") {
    const L = row.addStack(); L.layoutVertically(); L.size = new Size(fam === "large" ? 0 : 168, 0);
    if (!D.v) {
      txt(L, "Open Jarvis › The Lab › Send to widget", Font.systemFont(12), DIM, 3);
    } else if (!fresh) {
      txt(L, "NEW DAY", mono(9), C2);
      txt(L, "Open Jarvis and tap Send to widget for today's chores", Font.systemFont(12), DIM, 3);
    } else {
      txt(L, "TODAY · " + D.today + "/" + D.goal + " XP", mono(9), C2);
      L.addSpacer(3);
      for (const c of D.chores || []) txt(L, (c.done ? "■ " : "□ ") + c.t, Font.systemFont(12.5), c.done ? DIM : WHITE);
      if (D.ch) { L.addSpacer(2); txt(L, (D.ch.done ? "★ " : "☆ ") + D.ch.t, Font.mediumSystemFont(12.5), D.ch.done ? DIM : C1); }
    }
    row.addSpacer();
  }

  // right: Apex
  const R = row.addStack(); R.layoutVertically();
  txt(R, "APEX · PUBS", mono(9), C2);
  if (map) {
    txt(R, map.now, Font.boldSystemFont(fam === "small" ? 18 : 17), C1);
    if (map.end && map.end * 1000 > Date.now()) {
      const t = R.addDate(new Date(map.end * 1000)); t.applyTimerStyle(); t.font = Font.systemFont(11.5); t.textColor = DIM;
    }
    if (map.next) txt(R, "Next: " + map.next, Font.systemFont(11.5), DIM);
    if (map.ranked && fam !== "small") { R.addSpacer(4); txt(R, "RANKED", mono(9), C2); txt(R, map.ranked, Font.semiboldSystemFont(13), WHITE); }
  } else {
    txt(R, "Tap Send to widget in Jarvis (needs your Apex key)", Font.systemFont(11.5), DIM, 3);
  }
  if (fam === "small" && D.v && fresh) {
    R.addSpacer(4);
    const left = (D.chores || []).filter((c) => !c.done).length;
    txt(R, left ? left + " chores left" : "Chores done ✓", Font.systemFont(11.5), WHITE);
  }

  // Alfred's line of the day (Batman themes)
  if (D.alfred && fam !== "small" && (TID === "noir" || TID === "bat")) {
    w.addSpacer(4);
    const t = txt(w, D.alfred + "  — A.", TID === "noir" ? Font.italicSystemFont(10.5) : Font.semiboldSystemFont(10.5), TID === "noir" ? new Color("#e6dfcf", 0.85) : C1, 1);
  }

  // refresh when the map changes, or in 15 minutes
  let next = Date.now() + 15 * 60 * 1000;
  if (map && map.end && map.end * 1000 > Date.now()) next = Math.min(next, map.end * 1000 + 30 * 1000);
  w.refreshAfterDate = new Date(next);
  return w;
}

const widget = await build();
if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  await widget.presentMedium();
}
Script.complete();
