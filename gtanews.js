// Sources and sorting for the GTA 6 PC tab (Today > Gaming). This file is PUBLIC, so no keys go here.
// The hourly collector (tools/fetch-ainews.mjs) reads "feeds" from here too.
//   url   = the feed's address
//   hosts = only keep links to these sites
//   via   = true when the feed gathers other sites' stories (Google News writes "Headline - Site name")
(() => {
  const gnews = (q) => "https://news.google.com/rss/search?q=" + encodeURIComponent(q).replace(/%20/g, "+") + "&hl=en-US&gl=US&ceid=US:en";
  const feeds = [
    { name: "Google News", url: gnews('(intitle:"GTA 6" OR intitle:"GTA VI") intitle:PC when:7d'), hosts: ["news.google.com"], via: true },
    { name: "Google News", url: gnews('(intitle:"GTA 6" OR intitle:"GTA VI") intitle:PC when:21d (site:' + ["pcgamer.com", "ign.com", "gamesradar.com", "eurogamer.net", "theverge.com", "rockpapershotgun.com", "tomshardware.com", "techpowerup.com", "pcmag.com", "videogameschronicle.com", "insider-gaming.com"].join(" OR site:") + ")"), hosts: ["news.google.com"], via: true },
    { name: "Google News", url: gnews('("GTA 6" OR "GTA VI") (intitle:malware OR intitle:infostealer OR intitle:infostealers OR intitle:scams OR intitle:fake) when:21d'), hosts: ["news.google.com"], via: true },
    { name: "RockstarINTEL", url: "https://rockstarintel.com/feed/", hosts: ["rockstarintel.com"] },
  ];

  // Google News also carries copycat and ad-farm sites, so only stories from these newsrooms are kept.
  const TRUSTED = new Set(["ars technica", "bbc", "bitdefender", "bleepingcomputer", "bloomberg", "bloomberg.com", "cnbc", "cnet", "digital foundry", "dsogaming", "engadget", "eurogamer", "eurogamer.net", "forbes",
    "game informer", "gamesbeat", "gamesindustry.biz", "gamespot", "gamesradar+", "help net security", "hothardware", "ign", "insider gaming", "kotaku", "malwarebytes", "mashable", "notebookcheck", "pc gamer", "pc guide", "pcgamesn",
    "pcmag", "pcworld", "polygon", "reuters", "rock paper shotgun", "screenrant", "techcrunch", "techpowerup", "techradar", "techspot", "the guardian", "the register", "the verge", "thegamer", "tom's hardware", "tweaktown",
    "cyber daily", "huntress", "yahoo tech", "variety", "video games chronicle", "vgc", "vice", "windows central", "wired", "xda"]);

  const GTA6 = /\b(GTA|Grand Theft Auto)\s*(6|VI)\b/i;
  const PC = /\bPCs?\b|\bSteam(OS)?\b|\bmod(s|ded|der|ders|ding)?\b|nexus|\bWindows\b|\bGPUs?\b|\bRTX\b|\bports?\b|system requirements/i;
  // The game has a scam quest of its own, so the plain word "scam" isn't enough.
  const SCAM = /malware|infostealer|\bstealers?\b|phishing|backdoor|\btrojan|\bfake\b.*\b(ports?|installers?|downloads?|builds?|betas?|demos?|sites?|apps?|pages?)\b|\bscam(s|mers?)?\b.*\b(downloads?|PC|gamers|players|fans)\b|\b(downloads?|PC|gamers|players|fans)\b.*\bscam(s|mers?)?\b/i;
  // Never list step-by-step or download pages for unofficial copies: that's where the fakes live.
  const HOWTO = /\bhow to\b.*\b(download|install|play|run|get|emulate)\b|download (link|here|now)|free download|\bcrack(ed)?\b|torrent/i;
  const UNOFFICIAL = /unofficial|vodka|tequila|kerosene|homestead|larp|bootleg|leaked (xbox |ps5 )?build|DMCA|takedown|takes down|taken down|cease-and-desist|\bC&D\b|github|\bmod(s|ded|der|ders|ding)?\b|jailbr|recompil|emulat|pregnancy|\bports\b|\bthis port\b|port (dev|project|reach|vodka)|fans? (finish|manag)/i;
  const MAYBE = /rumou?r|\bleak(s|ed|er|ers)?\b|report(s|ed|edly)?\b|\bclaims?\b|insider|speculat|hopes?\b|\bhopium|suggest|\bhints?\b|\bcould\b|\bmay\b|\bmight\b|\bpossible\b|\blikely\b|believed|imminent|expect|predict|\bspark|\bbuzz\b|\bsoon(er)?\b|analyst|datamin|\?\s*$/i;
  const TIMING = /release|launch|reveal|official|window|\bdate\b|announce|\bcoming\b/i;

  const onHosts = (link, hosts) => {
    try { const u = new URL(link); return u.protocol === "https:" && hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h)); } catch (_) { return false; }
  };

  // Returns { title, src, group } or null to leave the story out. Groups: release, rumor, port, scam, more.
  function read(feed, it) {
    let title = String(it.title || "").replace(/\s+/g, " ").trim(), src = feed.name;
    if (!title || !onHosts(it.link, feed.hosts)) return null;
    if (feed.via) {
      const cut = title.lastIndexOf(" - ");
      if (cut < 1) return null;
      src = title.slice(cut + 3).trim(); title = title.slice(0, cut).trim();
      if (!TRUSTED.has(src.toLowerCase().replace(/’/g, "'"))) return null;
    }
    if (!GTA6.test(title) || HOWTO.test(title)) return null;
    // "Bigger than GTA 6" and "games like GTA 6" are about another game.
    const aboutPc = !/\b(than|like|unlike) (GTA|Grand Theft Auto) ?(6|VI)\b/i.test(title) && (PC.test(title.replace(/PC (Gamer|Guide|World)/gi, "")) || /\bgta (6|vi) (pc|mod)/i.test(String(it.cats || "")));
    const group = SCAM.test(title) ? "scam"
      : !aboutPc ? "more"
      : MAYBE.test(title) && TIMING.test(title) ? "rumor"
      : UNOFFICIAL.test(title) && !/release (is )?confirm|confirm(s|ed)?\b.*\b(PC|release)\b/i.test(title) ? "port"
      : MAYBE.test(title) ? "rumor" : "release";
    return { title, src, group };
  }

  // The box at the top. Written and checked by hand, so it always shows its date. Update it when Rockstar speaks.
  const status = {
    checked: "2026-12-29",
    head: "No official PC version yet",
    text: "Rockstar lists GTA 6 for PS5 and Xbox Series X|S only, with no PC date. Take-Two's December takedown notices mention its own upcoming “commercial release”, which some sites read as a PC version. That isn't an announcement.",
    warn: "Any GTA 6 PC download you see today is unofficial or fake. Security firms have found password-stealing malware in the fakes.",
    link: "https://support.rockstargames.com/articles/4QfG4FmZCf5W1gS8jy4UVT/grand-theft-auto-vi-platform-editions-and-versions",
    say: "There's no official P C version of G T A 6 yet, and no date.",
  };
  // Headlines that would make the box out of date. It takes two different newsrooms to trip it.
  const NEWS_BREAK = /\b(announces?|announced|reveals?|revealed|confirms?|confirmed|officially|out now|pre-?orders?|now available)\b/i;
  function boxMayBeOld(items) {
    const after = Date.parse(status.checked + "T23:59:59-05:00");
    const hits = items.filter((it) => it.group === "release" && it.at > after && /\bPC\b|\bSteam\b/.test(it.title) && NEWS_BREAK.test(it.title) && !/\b(no|not|isn'?t|without|unofficial)\b/i.test(it.title));
    return new Set(hits.map((it) => it.src)).size >= 2 ? hits[0] : null;
  }

  // Preview (?demo) only: real headlines from December 2026, so the preview looks like the real thing.
  const sample = () => [
    [9, "Unofficial GTA 6 PC port mods are already spiraling out of control, literally - Mashable"],
    [20, "Unofficial GTA 6 PC port Tequila 0.6.0 adds Max Ray Tracing and DualSense support - TweakTown"],
    [46, "Nexus Mods says GTA 6 PC release date is coming soon while promoting modathon - Notebookcheck"],
    [80, "Enjoying GTA VI, or still holding out for the PC version? - The Verge"],
    [100, "SixM trademark filed as Rockstar prepares GTA 6 Online and PC port - TweakTown"],
    [160, "Take-Two's Latest DMCA Notice Knocks GTA 6 PC Port \"Vodka\" Off GitHub - TechPowerUp"],
    [270, "GTA 6 Could Hit PC By March If Sony's DualSense Leak Proves True - HotHardware"],
    [300, "The first 10 GTA 6 mods we want when it comes to PC - PC Gamer"],
    [420, "Fake GTA VI PC installers seen distributing infostealers and backdoors - TechRadar"],
    [15, "Doctors Send Letter to Sam Houser Over GTA VI Hospital Violence", 3],
    [84, "Hidden GTA VI Setting Revealed, Rockstar To Fix A Major Complaint", 3],
  ].map(([h, title, f = 0]) => {
    const link = f ? "https://rockstarintel.com/" : "https://news.google.com/";
    return Object.assign({ link, at: Date.now() - h * 3600e3 }, read(feeds[f], { title, link }));
  }).filter((x) => x.group);

  window.GTA_NEWS = { feeds, read, status, boxMayBeOld, sample };
})();
