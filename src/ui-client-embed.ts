/**
 * Inline browser script fragment for wotter's `?embed=pane`, `?theme=`, and `#target=<name>` deep-link boot.
 *
 * Keeps `ui-client-script.ts` small while giving IDE side-panes compact chrome, in-place (`_self`)
 * cockpit navigation propagating `?embed=pane`, and direct Target Detail Drawer auto-open.
 */
export const CLIENT_EMBED_SCRIPT = `
  const urlParams = new URLSearchParams(window.location.search);
  const isEmbedPane = urlParams.get("embed") === "pane";
  if (isEmbedPane) document.documentElement.setAttribute("data-embed", "pane");
  const urlTheme = urlParams.get("theme");
  if (urlTheme === "light") document.documentElement.setAttribute("data-theme", "light");
  else if (urlTheme === "dark") document.documentElement.removeAttribute("data-theme");
  let initialDeepLinkHandled = false;

  function decorateCockpitUrl(rawUrl) {
    if (!isEmbedPane) return rawUrl;
    try {
      const parsed = new URL(String(rawUrl || "").trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return rawUrl;
      if (!parsed.searchParams.has("embed")) parsed.searchParams.set("embed", "pane");
      return parsed.toString();
    } catch {
      return rawUrl;
    }
  }

  function applyPaneLinkAttrs(link, label) {
    if (isEmbedPane) {
      link.target = "_self";
      link.removeAttribute("rel");
      link.setAttribute("aria-label", "Open " + label);
    } else {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", "Open " + label + " in new tab");
    }
  }

  function syncOpenFullLink() {
    const anchor = document.getElementById("open-full-link");
    if (!anchor) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("embed");
    const qs = params.toString();
    anchor.href = (window.location.pathname || "/") + (qs ? "?" + qs : "") + (window.location.hash || "");
  }

  function parseTargetHash(rawHash) {
    const text = String(rawHash || "").replace(/^#/, "").trim();
    if (!text) return null;
    const params = new URLSearchParams(text);
    const target = (params.get("target") || "").trim();
    return target || null;
  }

  function syncTargetHash(targetName) {
    try {
      const base = (window.location.pathname || "/") + (window.location.search || "");
      const next = targetName ? base + "#target=" + encodeURIComponent(targetName) : base;
      history.replaceState(null, "", next);
    } catch {
      // Hash mirroring is optional.
    }
    syncOpenFullLink();
  }

  function applyTargetDeepLink(force) {
    if (!lastPayload || !Array.isArray(lastPayload.targets)) return false;
    if (!force && initialDeepLinkHandled) return false;
    const wanted = parseTargetHash(window.location.hash);
    if (!wanted) {
      initialDeepLinkHandled = true;
      return false;
    }
    initialDeepLinkHandled = true;
    const found = lastPayload.targets.find((t) => t.name === wanted);
    if (!found) return false;
    openDetailDrawer(found);
    return true;
  }

  window.addEventListener("hashchange", () => {
    const wanted = parseTargetHash(window.location.hash);
    if (!wanted) {
      if (activeDrawerTargetName) closeDetailDrawer(true);
      syncOpenFullLink();
      return;
    }
    applyTargetDeepLink(true);
  });

  syncOpenFullLink();
`
