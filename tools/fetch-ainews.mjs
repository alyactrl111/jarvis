// Collects the AI news feeds listed in ainews.js into one small file, so the phone only
// ever talks to GitHub. Run by .github/workflows/ai-news.yml. No packages, no keys.
//   node tools/fetch-ainews.mjs out.json
import { readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";

const box = { window: {}, URL };
vm.runInNewContext(readFileSync(new URL("../ainews.js", import.meta.url), "utf8"), box);
const feeds = box.window.AI_NEWS.feeds;

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, c) => {
  if (c[0] !== "#") return NAMED[c.toLowerCase()] ?? all;
  const n = /^#x/i.test(c) ? parseInt(c.slice(2), 16) : Number(c.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});
const text = (s) => decode(String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
const tag = (x, name) => text((new RegExp("<" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + name + ">", "i").exec(x) || [])[1]);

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
  }).filter((it) => it.title && it.at && /^https:\/\//.test(it.link));
}

const out = { at: Date.now(), feeds: {} };
await Promise.all(feeds.map(async (f) => {
  try {
    const r = await fetch(f.url, { signal: AbortSignal.timeout(20000), headers: { "user-agent": "Mozilla/5.0 (compatible; RSS reader)", accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const items = parse(await r.text());
    if (!items.length) throw new Error("no stories found");
    out.feeds[f.url] = items;
    console.log("ok    " + f.name + ": " + items.length + ", newest " + new Date(Math.max(...items.map((i) => i.at))).toISOString());
  } catch (e) { console.log("MISS  " + f.name + " " + f.url + ": " + e.message); }
}));
if (!Object.keys(out.feeds).length) { console.error("No feed answered; keeping the old file."); process.exit(1); }
writeFileSync(process.argv[2], JSON.stringify(out));
