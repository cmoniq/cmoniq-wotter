import { CLIENT_BRAND_SCRIPT } from "./ui-brands.js"
import { CLIENT_ATTENTION_SCRIPT } from "./ui-client-attention.js"
import { CLIENT_EMBED_SCRIPT } from "./ui-client-embed.js"
import { CLIENT_SECTIONS_SCRIPT } from "./ui-client-sections.js"
import {
  CHEVRON_RIGHT_SVG,
  COPY_ICON_SVG,
  EMPTY_ICON_SVG,
  INVENTORY_GROUPS,
  OPEN_EXTERNAL_SVG,
  STATUS_PRIORITY,
} from "./ui-cockpit.js"

/** Client-side auto-refresh interval in milliseconds. */
export const UI_AUTO_REFRESH_MS = 15_000

/** Browser script for Layout A: Attention-First Operator Home, Tactile Launchers, Summarized Inventory, Detail Drawer. */
export function buildClientScript(): string {
  return `
(() => {
  const OPEN_SVG = ${JSON.stringify(OPEN_EXTERNAL_SVG)};
  const COPY_SVG = ${JSON.stringify(COPY_ICON_SVG)};
  const CHEV_SVG = ${JSON.stringify(CHEVRON_RIGHT_SVG)};
  const EMPTY_SVG = ${JSON.stringify(EMPTY_ICON_SVG)};
  const STATUS_RANK = ${JSON.stringify(STATUS_PRIORITY)};
  const GROUPS = ${JSON.stringify(INVENTORY_GROUPS)};
  const KIND_LABEL = Object.fromEntries(GROUPS.map(([k, , singular]) => [k, singular]));

  let lastPayload = null;
  let lastStatusDigest = "";
  let statusLoadSeq = 0;
  let lastCheckedMs = 0;
  let lastPollSeconds = 60;
  let lastFetchFailed = false;
  let lastReverseDeps = new Map();
  let boardManuallyToggled = false;
  let boardOpenState = false;
  const openInventoryKinds = new Set();
  let activeDrawerTargetName = null;
  let lastDrawerTrigger = null;

  try {
    const savedTheme = localStorage.getItem("wotter-theme");
    if (savedTheme === "light") document.documentElement.setAttribute("data-theme", "light");
  } catch { /* intentional: localStorage unavailable in private browsing */ }

  const themeBtn = document.getElementById("theme-btn");
  const refreshBtn = document.getElementById("refresh-btn");
  const metaEl = document.getElementById("meta");
  const overviewBandEl = document.getElementById("overview-band");
  const overviewStripEl = document.getElementById("overview-strip");
  const loadingStateEl = document.getElementById("loading-state");
  const loadingLabelEl = document.getElementById("loading-label");
  const errorBoxEl = document.getElementById("error-box");
  const errorDetailEl = document.getElementById("error-detail");
  const retryBtn = document.getElementById("retry-btn");
  const pauseEl = document.getElementById("taskybara-pause");
  const cockpitEl = document.getElementById("cockpit");
  const attentionSectionEl = document.getElementById("attention-section");
  const inventorySectionEl = document.getElementById("inventory-section");
  const detailBackdrop = document.getElementById("detail-backdrop");
  const detailDrawer = document.getElementById("detail-drawer");
  const detailTitle = document.getElementById("detail-title");
  const detailBadges = document.getElementById("detail-badges");
  const detailBody = document.getElementById("detail-body");
  const detailCloseBtn = document.getElementById("detail-close-btn");

  function isEditableTarget(target) {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
  }

  function formatAge(ms) {
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 5) return "just now";
    if (sec < 60) return sec + "s ago";
    const min = Math.floor(sec / 60);
    if (min < 60) return min + "m ago";
    return Math.floor(min / 60) + "h ago";
  }

  function updateMetaReadout() {
    if (!metaEl) return;
    if (lastFetchFailed) {
      metaEl.replaceChildren();
      const dot = el("span", "lc-dot");
      dot.setAttribute("data-tone", "bad");
      dot.setAttribute("aria-hidden", "true");
      const msg = lastCheckedMs > 0 ? "Offline · last checked " + formatAge(lastCheckedMs) : "Status fetch failed";
      metaEl.append(dot, el("span", "", msg));
      return;
    }
    if (lastCheckedMs > 0) {
      metaEl.textContent = "Checked " + formatAge(lastCheckedMs) + " · Poll " + lastPollSeconds + "s";
    }
  }

  function statusRank(status) { return Object.prototype.hasOwnProperty.call(STATUS_RANK, status) ? STATUS_RANK[status] : 4; }
  function sortAttention(list) {
    return list.slice().sort((a, b) => statusRank(a.status) - statusRank(b.status) || String(a.uiLabel || a.name).localeCompare(String(b.uiLabel || b.name)));
  }
  function statusTone(status) {
    return status === "current" ? "good" : status === "outdated" || status === "stale" ? "warn" : status === "failed" ? "bad" : status === "deferred" ? "open" : "other";
  }

  function isLocalUi(item) {
    if (item.kind === "service") return true;
    try {
      const host = new URL(item.uiUrl).hostname.toLowerCase();
      return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || host.endsWith(".localhost");
    } catch {
      return false;
    }
  }

  function displayAddress(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\\/+$/, "");
      return parsed.host + path;
    } catch {
      return rawUrl;
    }
  }

  function remediationCommand(item) {
    const reason = String(item.reason || "");
    const match = /\\brun:\\s*([a-zA-Z0-9._\\/:@ -]+?)(?:\\)|;|$)/.exec(reason);
    if (match && match[1] && match[1].trim()) return match[1].trim();
    if (item.kind === "health-check") return "wotter status " + item.name;
    return "wotter update " + item.name;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function makeTag(tone, text, extraClass) {
    const st = extraClass || (tone === "good" ? "st-aligned" : tone === "warn" ? "st-stale" : tone === "bad" ? "st-drifted" : tone === "open" ? "st-unimplemented" : "st-orphan");
    const tag = el("span", "lc-telemetry-tag " + st);
    if (tone) tag.setAttribute("data-tone", tone);
    const led = el("span", "lc-telemetry-led");
    led.setAttribute("aria-hidden", "true");
    tag.appendChild(led);
    if (text) tag.appendChild(document.createTextNode(text));
    return tag;
  }

  function makeOpenLink(url, label, text) {
    const link = el("a", "lc-docs-link");
    link.href = decorateCockpitUrl(url);
    applyPaneLinkAttrs(link, label);
    link.appendChild(el("span", "", text || "Open"));
    link.insertAdjacentHTML("beforeend", OPEN_SVG);
    return link;
  }

  function makeCopyButton(command, label, compact) {
    const btn = el("button", compact ? "lc-button lc-button-small" : "lc-button");
    btn.type = "button";
    btn.insertAdjacentHTML("beforeend", COPY_SVG);
    const textSpan = el("span", "", label || "Copy fix");
    btn.appendChild(textSpan);
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(command);
        } else {
          const ta = document.createElement("textarea");
          ta.value = command;
          ta.setAttribute("readonly", "");
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        const orig = textSpan.textContent;
        textSpan.textContent = "Copied!";
        setTimeout(() => { textSpan.textContent = orig; }, 1800);
      } catch {
        textSpan.textContent = "Copy failed";
        setTimeout(() => { textSpan.textContent = label || "Copy fix"; }, 1800);
      }
    });
    return btn;
  }

  function makeDisclosure(label, bodyNode, startOpen) {
    const details = el("details", "lc-disclosure wot-sha-fold");
    if (startOpen) details.open = true;
    details.appendChild(el("summary", "", label));
    const body = el("div", "lc-disclosure-body");
    body.appendChild(bodyNode);
    details.appendChild(body);
    return details;
  }

  ${CLIENT_EMBED_SCRIPT}
  function syncThemeSwitch() {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    themeBtn.setAttribute("aria-checked", isLight ? "false" : "true");
    themeBtn.setAttribute("aria-label", isLight ? "Light mode — switch to dark" : "Dark mode — switch to light");
  }
  syncThemeSwitch();
  themeBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* intentional: localStorage unavailable in private browsing */ }
    syncThemeSwitch();
    syncCockpitThemeLinks(next);
  });

  ${CLIENT_BRAND_SCRIPT}

  function makeLauncherCell(item) {
    const label = item.uiLabel || item.name;
    const tone = statusTone(item.status);
    const nonCurrent = item.status !== "current";
    const localCockpit = isLocalUi(item);
    const cell = el("a", "lc-launcher-tile");
    cell.href = decorateCockpitUrl(item.uiUrl, localCockpit);
    if (localCockpit) cell.setAttribute("data-cockpit-link", "1");
    applyPaneLinkAttrs(cell, label);
    cell.setAttribute("data-target", item.name);
    if (nonCurrent) cell.setAttribute("data-tone", tone);

    const headRow = el("span", "lc-launcher-head");
    const brandWrap = el("span", "lc-launcher-brand");
    const role = appendBrandIdentity(brandWrap, item.name, label);
    const statusWrap = el("span", nonCurrent ? "lc-launcher-status is-alert" : "lc-launcher-status");
    statusWrap.setAttribute("data-tone", tone);
    const dot = el("span", "lc-dot");
    dot.setAttribute("data-tone", tone);
    dot.setAttribute("aria-hidden", "true");
    statusWrap.appendChild(dot);
    if (nonCurrent) statusWrap.appendChild(el("span", "", statusLabel(item.status)));
    headRow.append(brandWrap, statusWrap);

    const footRow = el("span", "lc-launcher-foot");
    const meta = el("span", "lc-launcher-meta");
    meta.appendChild(el("span", "lc-launcher-addr", displayAddress(item.uiUrl)));
    if (role) meta.appendChild(el("span", "lc-launcher-role", role));
    const arrow = el("span", "lc-launcher-open");
    arrow.setAttribute("aria-hidden", "true");
    arrow.insertAdjacentHTML("beforeend", OPEN_SVG);
    footRow.append(meta, arrow);

    cell.append(headRow, footRow);
    return cell;
  }

  function renderLauncher(targets) {
    if (!cockpitEl) return;
    const uiTargets = targets.filter((t) => typeof t.uiUrl === "string" && t.uiUrl.length > 0);
    const local = sortAttention(uiTargets.filter((t) => isLocalUi(t)));
    const online = sortAttention(uiTargets.filter((t) => !isLocalUi(t)));
    const attentionAll = targets.filter((t) => t.status !== "current").length;

    cockpitEl.className = "lc-panel wot-launcher " + (attentionAll > 0 ? "lc-attn-option" : "lc-attn-primary");
    cockpitEl.replaceChildren();

    const head = el("header", "lc-panel-head");
    const h2 = el("h2", "", "Workspace Launchers");
    h2.id = "cockpit-heading";
    const healthyUi = uiTargets.filter((t) => t.status === "current").length;
    const summaryBits = [
      ...(local.length > 0 ? [local.length + " local"] : []),
      ...(online.length > 0 ? [online.length + " online"] : []),
      healthyUi + "/" + uiTargets.length + " current",
    ];
    head.append(h2, el("span", "lc-small-print lc-mono", summaryBits.join(" · ")));
    cockpitEl.appendChild(head);

    const panelBody = el("div", "lc-panel-body wot-launcher-body");
    if (uiTargets.length === 0) {
      const empty = el("div", "lc-empty-state");
      empty.insertAdjacentHTML("beforeend", EMPTY_SVG);
      empty.appendChild(el("p", "lc-small-print", "No targets declare a uiUrl in this wotter configuration."));
      panelBody.appendChild(empty);
      cockpitEl.appendChild(panelBody);
      return;
    }
    if (local.length > 0) {
      const grid = el("div", "lc-launcher-grid");
      grid.setAttribute("aria-label", "Local dev cockpits");
      for (const item of local) grid.appendChild(makeLauncherCell(item));
      panelBody.appendChild(grid);
    }
    if (online.length > 0) {
      const onlineNonCurrent = online.filter((t) => t.status !== "current").length;
      const fold = el("details", "lc-disclosure wot-board-fold");
      const initialOpen = boardManuallyToggled ? boardOpenState : onlineNonCurrent > 0;
      fold.open = initialOpen;
      fold.appendChild(el("summary", "", onlineNonCurrent > 0
        ? "Remote & online services · " + onlineNonCurrent + " need attention · " + (online.length - onlineNonCurrent) + " healthy"
        : "Remote & online services · " + online.length + " healthy"));
      fold.addEventListener("toggle", () => {
        if (!boardManuallyToggled && fold.open === initialOpen) return;
        boardManuallyToggled = true;
        boardOpenState = fold.open;
      });
      const body = el("div", "lc-disclosure-body");
      const grid = el("div", "lc-launcher-grid");
      for (const item of online) grid.appendChild(makeLauncherCell(item));
      body.appendChild(grid);
      fold.appendChild(body);
      panelBody.appendChild(fold);
    }
    cockpitEl.appendChild(panelBody);
  }

  ${CLIENT_ATTENTION_SCRIPT}
  ${CLIENT_SECTIONS_SCRIPT}

  function render() {
    if (!lastPayload) return;
    const targets = lastPayload.targets || [];
    lastReverseDeps = buildReverseDepsMap(targets);
    renderOverviewStrip(targets);
    renderTaskybaraPause(lastPayload.taskybaraPause, lastPayload.taskybaraRegistered);
    renderLauncher(targets);
    renderAttentionSection(targets);
    renderHealthyInventory(targets);
    if (activeDrawerTargetName) {
      const updated = targets.find((t) => t.name === activeDrawerTargetName);
      if (updated) renderDetailDrawerContent(updated);
    } else {
      applyTargetDeepLink(false);
    }
  }

  function computeStatusDigest(p) {
    return p ? JSON.stringify({ reg: p.taskybaraRegistered ?? null, pause: p.taskybaraPause || null, targets: (p.targets || []).map((t) => [t.name, t.status, t.desiredIdentity ?? null, t.observedIdentity ?? null, t.reason || "", t.uiUrl || "", t.deferredSince || "", Array.isArray(t.dependsOn) ? t.dependsOn : []]) }) : "";
  }
  function setReadyVisible(v) { if (overviewBandEl) overviewBandEl.hidden = !v; if (cockpitEl) cockpitEl.hidden = !v; }
  function showLoadingState(label) {
    if (errorBoxEl) errorBoxEl.hidden = true;
    setReadyVisible(false);
    if (overviewStripEl) overviewStripEl.hidden = true;
    if (attentionSectionEl) { attentionSectionEl.hidden = true; attentionSectionEl.replaceChildren(); }
    if (inventorySectionEl) { inventorySectionEl.hidden = true; inventorySectionEl.replaceChildren(); }
    if (loadingLabelEl) loadingLabelEl.textContent = label || "Loading live target status…";
    if (loadingStateEl) loadingStateEl.hidden = false;
  }
  async function loadStatus(forceRefresh) {
    const seq = ++statusLoadSeq;
    const clearAndLoad = Boolean(forceRefresh) || !lastPayload;
    refreshBtn.disabled = true; refreshBtn.textContent = "Checking…";
    if (clearAndLoad) showLoadingState(forceRefresh ? "Refreshing live target status…" : "Loading live target status…");
    try {
      const res = await fetch(forceRefresh ? "/api/status?refresh=1" : "/api/status", { cache: "no-store" });
      if (seq !== statusLoadSeq) return;
      if (!res.ok) throw new Error("HTTP " + res.status);
      const nextPayload = await res.json();
      if (seq !== statusLoadSeq) return;
      const nextDigest = computeStatusDigest(nextPayload);
      lastPayload = nextPayload;
      lastCheckedMs = Date.parse(lastPayload.checkedAt) || Date.now();
      lastPollSeconds = lastPayload.pollIntervalSeconds || 60;
      lastFetchFailed = false;
      if (errorBoxEl) errorBoxEl.hidden = true;
      if (loadingStateEl) loadingStateEl.hidden = true;
      setReadyVisible(true);
      if (inventorySectionEl) inventorySectionEl.hidden = false;
      updateMetaReadout();
      if (clearAndLoad || nextDigest !== lastStatusDigest) { lastStatusDigest = nextDigest; render(); }
    } catch (err) {
      if (seq !== statusLoadSeq) return;
      lastFetchFailed = true;
      if (loadingStateEl) loadingStateEl.hidden = true;
      setReadyVisible(true);
      updateMetaReadout();
      if (errorBoxEl && errorDetailEl) { errorDetailEl.textContent = "Could not load status from wotter (" + (err && err.message ? err.message : String(err)) + ")."; errorBoxEl.hidden = false; }
    } finally { if (seq === statusLoadSeq) { refreshBtn.disabled = false; refreshBtn.textContent = "Refresh"; } }
  }
  if (retryBtn) retryBtn.addEventListener("click", () => { void loadStatus(true); if (typeof refreshSystemMap === "function") void refreshSystemMap(true); });
  refreshBtn.addEventListener("click", () => { void loadStatus(true); if (typeof refreshAvailableCockpits === "function") void refreshAvailableCockpits(true); if (typeof refreshSystemMap === "function") void refreshSystemMap(true); });
  window.addEventListener("keydown", (evt) => {
    if (evt.ctrlKey || evt.metaKey || evt.altKey || isEditableTarget(evt.target)) return;
    const palette = document.getElementById("cockpits-palette");
    if ((palette && palette.open) || evt.key !== "r") return;
    evt.preventDefault(); void loadStatus(true); if (typeof refreshAvailableCockpits === "function") void refreshAvailableCockpits(true); if (typeof refreshSystemMap === "function") void refreshSystemMap(true);
  });
  void loadStatus(false); setInterval(updateMetaReadout, 1000); setInterval(() => { void loadStatus(false); if (typeof refreshSystemMap === "function") void refreshSystemMap(false); }, ${UI_AUTO_REFRESH_MS});
`
}
