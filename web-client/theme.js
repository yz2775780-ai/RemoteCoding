// Modified by RemoteCoding contributors. See NOTICE.
// Run before the stylesheet so the first paint uses the saved appearance.
(() => {
  const key = "remodex.appearance";
  const system = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  let mode = "system";
  function apply(value) {
    mode = ["light", "dark"].includes(value) ? value : "system";
    const dark = mode === "system" ? system.matches : mode === "dark";
    root.dataset.theme = dark ? "dark" : "light";

    for (const select of document.querySelectorAll(".appearance select")) {
      select.value = mode;
      select.previousElementSibling.querySelector("use").setAttribute("href", "#theme-" + mode);
    }
  }
  try { apply(localStorage.getItem(key)); } catch { apply("system"); }
  system.addEventListener("change", () => apply(mode));
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) apply(event.newValue);
  });
  document.addEventListener("DOMContentLoaded", () => {
    // Use the same palette as the workspace, including engine changes.
    const syncChrome = () => {
      meta.content = getComputedStyle(root).getPropertyValue("--paper").trim();
    };
    new MutationObserver(syncChrome).observe(root, { attributeFilter: ["data-theme", "data-engine"] });
    syncChrome();
    const template = document.getElementById("theme-picker");
    for (const slot of document.querySelectorAll(".appearance")) {
      slot.append(template.content.cloneNode(true));
      slot.addEventListener("change", event => {
        apply(event.target.value);
        try { localStorage.setItem(key, mode); } catch { /* Keep this tab usable. */ }
      });
    }
    apply(mode);
  });
})();
