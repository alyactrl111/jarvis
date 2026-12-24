// Common services for the Subscriptions tab: the "tap one you have" buttons and their cancel links.
// This file is PUBLIC (anyone can read it), so never put your own subscriptions or prices here.
// Yours are typed in the app and stay on your phone.
//   kind   = one of SUBS_KINDS below
//   manage = the page where you change or cancel it ("" = Jarvis offers a web search instead)
window.SUBS_KINDS = { video: "📺 Video", music: "🎵 Music", games: "🎮 Games", apps: "💻 Apps & cloud", shopping: "📦 Shopping", fitness: "💪 Fitness", bills: "📱 Phone & bills", other: "✨ Other" };

window.SUBS_CATALOG = [
  { name: "Netflix", kind: "video", manage: "https://www.netflix.com/account" },
  { name: "Disney+", kind: "video", manage: "https://www.disneyplus.com/account" },
  { name: "Hulu", kind: "video", manage: "https://secure.hulu.com/account" },
  { name: "HBO Max", kind: "video", manage: "" },
  { name: "Paramount+", kind: "video", manage: "https://www.paramountplus.com/account/" },
  { name: "Peacock", kind: "video", manage: "https://www.peacocktv.com/account" },
  { name: "YouTube Premium", kind: "video", manage: "https://www.youtube.com/paid_memberships" },
  { name: "Crunchyroll", kind: "video", manage: "" },
  { name: "Apple TV", kind: "video", manage: "https://apps.apple.com/account/subscriptions" },
  { name: "Spotify", kind: "music", manage: "https://www.spotify.com/account/" },
  { name: "Apple Music", kind: "music", manage: "https://apps.apple.com/account/subscriptions" },
  { name: "iCloud+", kind: "apps", manage: "https://support.apple.com/en-us/118428" },
  { name: "Google One", kind: "apps", manage: "https://one.google.com/settings" },
  { name: "Microsoft 365", kind: "apps", manage: "https://account.microsoft.com/services" },
  { name: "ChatGPT", kind: "apps", manage: "" },
  { name: "Claude", kind: "apps", manage: "https://claude.ai/settings/billing" },
  { name: "Canva", kind: "apps", manage: "" },
  { name: "Adobe", kind: "apps", manage: "https://account.adobe.com/plans" },
  { name: "Xbox Game Pass", kind: "games", manage: "https://account.microsoft.com/services" },
  { name: "PlayStation Plus", kind: "games", manage: "" },
  { name: "Nintendo Switch Online", kind: "games", manage: "" },
  { name: "Discord Nitro", kind: "games", manage: "" },
  { name: "Amazon Prime", kind: "shopping", manage: "https://www.amazon.com/yourmembershipsandsubscriptions" },
  { name: "Walmart+", kind: "shopping", manage: "" },
  { name: "DoorDash DashPass", kind: "shopping", manage: "" },
  { name: "Uber One", kind: "shopping", manage: "" },
  { name: "Gym", kind: "fitness", manage: "" },
  { name: "Phone plan", kind: "bills", manage: "" },
  { name: "Internet", kind: "bills", manage: "" },
];

// Places that list what you're paying for, for finding ones you forgot.
window.SUBS_FIND = [
  { name: "Apple", why: "Anything you signed up for in an iPhone app.", url: "https://apps.apple.com/account/subscriptions" },
  { name: "Google Play", why: "Anything from an Android app.", url: "https://play.google.com/store/account/subscriptions" },
  { name: "PayPal", why: "Companies allowed to charge you automatically.", url: "https://www.paypal.com/myaccount/autopay/" },
  { name: "Amazon", why: "Prime, channels and Subscribe & Save.", url: "https://www.amazon.com/yourmembershipsandsubscriptions" },
];
