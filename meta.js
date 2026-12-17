// Apex "Meta" snapshot. No free live feed exists for this, so it's a dated
// snapshot that gets refreshed by hand. Only add numbers with a source.
window.APEX_META = {
  season: "Season 31: Cipher",
  updated: "Nov 2026",
  topLegends: {
    title: "Most picked by top Predators",
    note: "1,310 Predators, Nov 15–16",
    source: "ApexRanked (via GameArenaX)",
    items: [
      { name: "Pathfinder", pct: 20.9 },
      { name: "Loba", pct: 17.0 },
      { name: "Revenant", pct: 15.3 },
    ],
  },
  topWeapons: {
    title: "Top-rated weapons",
    note: "S-tier on the Season 31 tier list",
    source: "shotcall.gg",
    items: ["Nemesis Burst AR", "Prowler Burst PDW", "C.A.R. SMG"],
  },
  // Pro (ALGS) team comps: filled in once Year 6 matches are played and reported.
  proComps: null,
};
