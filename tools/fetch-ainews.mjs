// Collects the news feeds listed in ainews.js into one small file, so the phone only ever
// talks to GitHub. Run by .github/workflows/ai-news.yml. No packages, no keys.
//   node tools/fetch-ainews.mjs out.json [previous.json]
// The file: { at, feeds: { address: [story] }, got: { address: when it last answered } }
// To collect another tab's feeds too, add its list file to LISTS (it needs window.X = { feeds: [{ name, url, hosts }] }).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";

const LISTS = ["ainews.js", "gtanews.js"];
const PREVIOUS = "https://raw.githubusercontent.com/alyactrl111/jarvis/news-data/ainews.json";
const DAY = 86400e3, KEEP = 21 * DAY, MOST = 40, BIGGEST = 8e6;
const WAITS = process.env.NEWS_FAST ? [0, 0] : [0, 4000, 12000];
const [, , outFile, previousFile] = process.argv;

const feeds = LISTS.map((f) => new URL("../" + f, import.meta.url)).filter((u) => existsSync(u)).flatMap((u) => {
  const box = { window: {}, URL };
  try { vm.runInNewContext(readFileSync(u, "utf8"), box, { timeout: 2000 }); }
  catch (e) { console.log("MISS  list " + u.pathname.split("/").pop() + ": " + e.message); return []; } // one broken list never stops the others
  return Object.values(box.window).flatMap((x) => (x && Array.isArray(x.feeds) ? x.feeds.filter((f) => f && f.name && /^https:/.test(f.url)) : []));
});

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, c) => {
  if (c[0] !== "#") return NAMED[c.toLowerCase()] ?? all;
  const n = /^#x/i.test(c) ? parseInt(c.slice(2), 16) : Number(c.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});
const text = (s) => decode(String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
const tag = (x, name) => text((new RegExp("<" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + name + ">", "i").exec(x) || [])[1]);

// A story is kept only if it has a title, a sensible date and a link to that source's own site.
function good(f, it) {
  if (!it || typeof it.title !== "string" || !it.title || typeof it.link !== "string") return false;
  if (!(it.at > 0) || it.at > Date.now() + DAY) return false;
  try {
    const u = new URL(it.link);
    return u.protocol === "https:" && (!f.hosts || f.hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h)));
  } catch { return false; }
}

// Reads both kinds of feed: RSS (<item>) and Atom (<entry>).
function parse(xml) {
  return [...xml.matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)].slice(0, 20).map(([x]) => {
    const alt = /<link\b(?=[^>]*rel="alternate")[^>]*href="([^"]+)"/i.exec(x) || /<link\b[^>]*href="([^"]+)"/i.exec(x);
    const cats = [...x.matchAll(/<category\b([^>]*?)(?:\/>|>([\s\S]*?)<\/category>)/gi)].map((m) => text(m[2]) || decode((/term="([^"]*)"/.exec(m[1]) || [])[1] || ""));
    return {
      title: tag(x, "title").slice(0, 300),
      link: tag(x, "link") || (alt ? decode(alt[1]) : ""),
      at: Date.parse(tag(x, "pubDate") || tag(x, "published") || tag(x, "updated")) || 0,
      cats: cats.join(" ").slice(0, 300),
      desc: (tag(x, "description") || tag(x, "summary")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200),
    };
  });
}

async function ask(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { "user-agent": "Mozilla/5.0 (compatible; RSS reader)", accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" } });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const body = await r.text();
  if (body.length > BIGGEST) throw new Error("too big");
  return body;
}

let before = {};
try { before = JSON.parse(previousFile ? readFileSync(previousFile, "utf8") : await ask(PREVIOUS)) || {}; }
catch (e) { console.log("note  no earlier file to build on: " + e.message); }

const out = { at: Date.now(), feeds: {}, got: {} };
let answered = 0;
await Promise.all(feeds.map(async (f) => {
  let fresh = [], why = "";
  for (const wait of WAITS) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      fresh = parse(await ask(f.url)).filter((it) => good(f, it));
      if (fresh.length) break;
      why = "no usable stories";
    } catch (e) { why = e.message; if (/HTTP 4(0[0-4]|10)/.test(why)) break; /* a clear no: don't push */ }
  }
  // Stories already collected stay for 3 weeks, so one bad hour never empties a source.
  const had = before.feeds && Array.isArray(before.feeds[f.url]) ? before.feeds[f.url].filter((it) => good(f, it)) : [];
  const links = new Set(fresh.map((it) => it.link)), titles = new Set(fresh.map((it) => it.title));
  const all = fresh.concat(had.filter((it) => !links.has(it.link) && !titles.has(it.title)))
    .filter((it) => it.at > Date.now() - KEEP).sort((a, b) => b.at - a.at).slice(0, MOST);
  if (fresh.length) answered++;
  const got = fresh.length ? out.at : Number((before.got || {})[f.url]) || (had.length ? Number(before.at) || 0 : 0);
  if (!fresh.length && !had.length) { console.log("MISS  " + f.name + " " + f.url + ": " + why); return; }
  out.feeds[f.url] = all;
  out.got[f.url] = got;
  console.log((fresh.length ? "ok    " : "KEPT  ") + f.name + ": " + all.length + " stories" + (fresh.length ? "" : " from before (" + why + ")"));
}));
if (!answered) { console.error("No feed answered; keeping the old file."); process.exit(1); }
writeFileSync(outFile, JSON.stringify(out));
