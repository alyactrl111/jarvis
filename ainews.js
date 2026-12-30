// Sources and sorting for the AI news tab. This file is PUBLIC, so no keys go here.
//   name    = shown on each story
//   url     = the site's own RSS feed
//   topic   = where a story goes when no sorting word matches
//   hosts   = the only sites its links may open; anything else is thrown away
//   company = true when the company is writing about itself (gets a COMPANY tag)
//   onlyAI  = true for sites that also cover other things: keep only the AI stories
(() => {
  // Anthropic has no news feed of its own. These four are rebuilt from its public pages by an open-source
  // project (github.com/Olshansk/rss-feeds), so their links are held to Anthropic's own sites.
  const ANTHROPIC = "https://raw.githubusercontent.com/Olshansk/rss-feeds/main/feeds/feed_anthropic_";
  const own = ["anthropic.com", "claude.com"];
  const feeds = [
    { name: "Anthropic", url: ANTHROPIC + "news.xml", topic: "progress", company: true, hosts: own },
    { name: "Anthropic", url: ANTHROPIC + "research.xml", topic: "progress", company: true, hosts: own },
    { name: "Anthropic", url: ANTHROPIC + "red.xml", topic: "safety", company: true, hosts: own },
    { name: "Anthropic", url: ANTHROPIC + "engineering.xml", topic: "progress", company: true, hosts: own },
    { name: "TechCrunch", url: "https://techcrunch.com/tag/anthropic/feed/", topic: "progress", hosts: ["techcrunch.com"] },
    { name: "TechCrunch", url: "https://techcrunch.com/category/artificial-intelligence/feed/", topic: "progress", hosts: ["techcrunch.com"] },
    { name: "Center for AI Safety", url: "https://newsletter.safe.ai/feed", topic: "safety", hosts: ["safe.ai"] },
    { name: "Transformer", url: "https://www.transformernews.ai/feed", topic: "safety", hosts: ["transformernews.ai"] },
    { name: "Tech Policy Press", url: "https://www.techpolicy.press/rss/feed.xml", topic: "rules", onlyAI: true, hosts: ["techpolicy.press"] },
    { name: "European Commission", url: "https://digital-strategy.ec.europa.eu/en/rss.xml", topic: "rules", onlyAI: true, hosts: ["ec.europa.eu"] },
    { name: "OpenAI", url: "https://openai.com/news/rss.xml", topic: "progress", company: true, hosts: ["openai.com"] },
    { name: "Google DeepMind", url: "https://deepmind.google/blog/rss.xml", topic: "progress", company: true, hosts: ["deepmind.google", "blog.google"] },
    { name: "MIT Technology Review", url: "https://www.technologyreview.com/topic/artificial-intelligence/feed", topic: "progress", onlyAI: true, hosts: ["technologyreview.com"] },
    { name: "The Verge", url: "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml", topic: "progress", hosts: ["theverge.com"] },
  ];
  // Is this link really one of that source's own pages? Asked when a story arrives, when a saved one is loaded, and when it is drawn.
  function okLink(name, link) {
    try {
      const u = new URL(link), hosts = feeds.filter((f) => f.name === name).flatMap((f) => f.hosts);
      return u.protocol === "https:" && !u.username && !u.port && hosts.some((h) => u.hostname === h || u.hostname.endsWith("." + h));
    } catch (_) { return false; }
  }
  const aboutAnthropic = (feed, it) => feed.name === "Anthropic" || /anthropic|\bclaude\b/i.test(it.title + " " + it.cats);

  const RULES = /regulat|\blaws?\b|lawsuit|legislat|\bAI Act\b|congress|\bsenat|parliament|\bbills?\b|\bban(s|ned)?\b|\bcourts?\b|\bsu(e|es|ed|ing)\b|government|\bpolicy\b|\bfederal\b|\bfeds\b|\bFTC\b|\bEU\b|antitrust|executive order|attorney general|treaty|midterm|copyright|white house|\belections?\b/i;
  const SAFETY = /safety|\bsafe\b|\brisk(s|y)?\b|\bharm|threat|danger|\balign(ed|ment)\b|misalign|oversight|extinction|superintelligence|\bpac(e|ing)\b|speed limit|safeguard|constitution|\baligning\b|deceptive|misuse|vulnerabilit|guardrail|cryptograph|cryptanaly|surveillance|personal data|scanned your|jailbreak|honeytoken|\bpause\b|deepfake|security|cyber|\battacks?\b|\bhack|encryption|crypto war|privacy|whistleblow|conscious|\bscams?\b/i;
  const MODEL_NAME = "(GPT|Claude|Opus|Sonnet|Haiku|Gemini|Gemma|Llama|Grok|Mistral|Qwen|DeepSeek|Kimi|Phi|Nova|Muse|Lyria|Veo|Sora|Nano Banana)";
  const MODELS = new RegExp("\\b(introducing|launch(es|ed)?|releas(es|ed|ing)|unveil(s|ed)?|debut(s|ed)?|rolls? out|announc(es|ed|ing)|new)\\b.*(\\bmodels?\\b|\\b" + MODEL_NAME + "\\b)|\\bAI models?\\b|\\bfrontier (\\w+ )?models?\\b", "i");
  // How a company names a release on its own blog: "Introducing X", or "Lyria 4: ...".
  const RELEASE = /^introducing\b|^[A-Z][\w .\-‑]{1,30} \d+(\.\d+)?\s*(:|brings\b|$)|\b(Live|Gemini|GPT)[\s\-‑]\w* ?\d/;
  const ABOUT_AI = /\bA\.?I\.?\b|artificial intelligence|machine learning|chatbot|\bbots?\b|deepfake|algorithm|\bLLMs?\b|OpenAI|Anthropic|ChatGPT/i;

  // Returns the topic for one story, or "" to leave it out.
  function sort(feed, it) {
    const title = String(it.title || ""), cats = String(it.cats || "");
    if (!title || /gift guide|\bpodcasts?\b|who contributed to|\bis hiring\b|^hiring:|customer-stories/i.test(title + " " + it.link)) return "";
    if (feed.onlyAI && !ABOUT_AI.test(title + " " + String(it.desc || "").replace(/<[^>]*>/g, " "))) return "";
    if (!okLink(feed.name, it.link)) return "";
    // "Anthropic bans use of Claude to..." is a company's own rule, not a law.
    if (RULES.test(title.replace(/^(Anthropic|OpenAI|Google|Meta|Microsoft|xAI) bans\b/i, ""))) return "rules";
    if (/safety/i.test(cats) || SAFETY.test(title)) return "safety";
    if (MODELS.test(title) || (feed.company && (/\brelease\b/i.test(cats) || (RELEASE.test(title) && !/^how\b|helps?\b/i.test(title))))) return "models";
    if (/regulation|antitrust|lawsuit/i.test(cats)) return "rules";
    return feed.topic;
  }

  // Preview (?demo) only: real headlines from December 2026, so the preview looks like the real thing.
  const sample = () => [
    [9, "TechCrunch", "2026 was the year AI pace-quitting became a thing", "https://techcrunch.com/2026/12/25/2026-was-the-year-ai-pace-quitting-became-a-thing/", "AI, Government & Policy, ai safety, Anthropic"],
    [18, "MIT Technology Review", "AI is giving people an extreme case of future shock", "https://www.technologyreview.com/2026/12/24/1151655/book-review-ai-giving-extreme-future-shock/", ""],
    [30, "TechCrunch", "Popular to-do app Things now works with ChatGPT and Claude", "https://techcrunch.com/2026/12/24/popular-to-do-app-things-now-works-with-chatgpt-and-claude/", "AI, Apps"],
    [40, "TechCrunch", "Sam Altman proposes a new federal agency, says AI safety 'requires the attention of the federal government'", "https://techcrunch.com/2026/12/23/sam-altman-proposes-a-new-federal-agency-says-ai-safety-requires-the-attention-of-the-federal-government/", "AI"],
    [44, "TechCrunch", "Cloudflare reports 3,000% jump in cyberattack response calls in December as AI hacking takes off", "https://techcrunch.com/2026/12/23/cloudflare-reports-3000-jump-in-cyberattack-response-calls-in-december-as-ai-hacking-takes-off/", "AI, Security"],
    [60, "OpenAI", "An update on OpenAI's approach to safety cases", "https://openai.com/index/openai-safety-cases-update", "Safety and Alignment"],
    [62, "Google DeepMind", "Bringing real-time security oversight to AI agents", "https://deepmind.google/blog/bringing-real-time-security-oversight-to-ai-agents/", ""],
    [64, "MIT Technology Review", "AI in science: 5 existential questions, answered", "https://www.technologyreview.com/2026/12/22/1151371/ai-science-5-existential-questions-answered/", ""],
    [66, "TechCrunch", "Indian nonprofit asks competition regulator to block Muse on WhatsApp unless rival AI assistants are allowed", "https://techcrunch.com/2026/12/22/indian-nonprofit-asks-competition-regulator-to-block-muse-on-whatsapp-unless-rival-ai-assistants-are-allowed/", "AI, Government & Policy"],
    [68, "Transformer", "How do we pace the AI frontier?", "https://www.transformernews.ai/p/how-do-we-pace-the-ai-frontier-pacing-rsi-pause-compute-limits-safety", ""],
    [80, "OpenAI", "Introducing OpenAI Voyager", "https://openai.com/index/voyager", "Release"],
    [84, "TechCrunch", "Anthropic releases new Sonnet and Opus models with enhanced 3D skills", "https://techcrunch.com/2026/12/21/anthropic-releases-new-sonnet-and-opus-models-with-enhanced-3d-skills/", "AI, Anthropic"],
    [86, "OpenAI", "GPT-Ada helps physicists make progress on decades-old problems", "https://openai.com/index/gpt-ada-physics", "Science"],
    [87, "Anthropic", "Introducing Claude Opus 5.6 and Claude Sonnet 5.6", "https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6", ""],
    [88, "Anthropic", "Updating Claude's constitution", "https://www.anthropic.com/news/updating-claudes-constitution", ""],
    [89, "Anthropic", "Piloting a speed limit on AI self-improvement", "https://www.anthropic.com/news/piloting-a-speed-limit", ""],
    [63, "Anthropic", "Will Claude discover dark matter? No, but it can help (a lot)", "https://www.anthropic.com/research/will-claude-discover-dark-matter", ""],
    [42, "TechCrunch", "Inside Anthropic, AI agents run the show and humans try to catch up", "https://techcrunch.com/2026/12/23/inside-anthropic-ai-agents-run-the-show-and-humans-try-to-catch-up/", "AI, Anthropic"],
    [130, "TechCrunch", "Is Anthropic restricting AI research for safety — or to 'kneecap' its competitors?", "https://techcrunch.com/2026/12/19/is-anthropic-restricting-ai-research-for-safety-or-to-kneecap-its-competitors/", "AI, Government & Policy, Anthropic"],
    [90, "TechCrunch", "OpenAI wants partners for GPT-Ada, a powerful unreleased AI model", "https://techcrunch.com/2026/12/21/openai-wants-partners-for-gpt-ada-a-powerful-unreleased-ai-model/", "AI, OpenAI"],
    [250, "Google DeepMind", "Lyria 4: Evolving music generation into co-production", "https://deepmind.google/blog/lyria-4-evolving-music-generation-into-co-production/", ""],
    [252, "Google DeepMind", "Gemini Decision 2: A frontier decision model", "https://deepmind.google/blog/gemini-decision-2-a-frontier-decision-model/", ""],
    [90, "Tech Policy Press", "What to Expect From AI and Cybersecurity in 2027", "https://techpolicy.press/what-to-expect-from-ai-and-cybersecurity-in-2027", ""],
    [430, "European Commission", "EU ban on AI 'nudification' apps starts to apply", "https://digital-strategy.ec.europa.eu/en/news/eu-ban-ai-nudification-apps-starts-apply", ""],
  ].map(([h, src, title, link, cats]) => {
    const f = feeds.find((x) => x.name === src);
    return { title, link, at: Date.now() - h * 3600e3, src, co: !!f.company, an: aboutAnthropic(f, { title, cats }), topic: sort(f, { title, link, cats, desc: "AI" }) };
  });

  // The hourly file made by .github/workflows/ai-news.yml.
  const ready = "https://raw.githubusercontent.com/alyactrl111/jarvis/news-data/ainews.json";

  window.AI_NEWS = { ready, feeds, okLink, sort, sample, aboutAnthropic };
})();
