// Runs before the page draws: the version number (read from "start.js?v=NN" in
// index.html) and the saved theme, so there is no flash of the wrong look.
window.JARVIS_VERSION = Number(new URL(document.currentScript.src).searchParams.get("v")) || 0;
try {
  const theme = new URLSearchParams(location.search).has("demo") ? "" : localStorage.getItem("theme");
  if (theme && theme !== "jarvis") document.documentElement.dataset.theme = theme;
} catch (e) {}
