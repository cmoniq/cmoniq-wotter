import { CLIENT_BRAND_SCRIPT } from "./ui-brands.js"
import { CLIENT_SECTIONS_SCRIPT } from "./ui-client-sections.js"
import {
  EMPTY_ICON_SVG,
  INVENTORY_GROUPS,
  OPEN_EXTERNAL_SVG,
  STATUS_PRIORITY,
} from "./ui-cockpit.js"

/** Client-side auto-refresh interval in milliseconds. */
export const UI_AUTO_REFRESH_MS = 15_000

/** Browser script for Layout A: Attention-First Operator Home, Compact Launchers, Quiet Inventory, Detail Drawer. */
export function buildClientScript(): string {
  return `
(() => {
  const OPEN_SVG = ${JSON.stringify(OPEN_EXTERNAL_SVG)};
  const EMPTY_SVG = ${JSON.stringify(EMPTY_ICON_SVG)};
  const STATUS_RANK = ${JSON.stringify(STATUS_PRIORITY)};
  const GROUPS = ${JSON.stringify(INVENTORY_GROUPS)};
  const KIND_LABEL = Object.fromEntries(GROUPS.map(([k, , singular]) => [k, singular]));

  let lastPayload = null;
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
  const attentionTextEl = document.getElementById("attention-text");
  const overviewStripEl = document.getElementById("overview-strip");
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

  function statusRank(status) {
    return Object.prototype.hasOwnProperty.call(STATUS_RANK, status) ? STATUS_RANK[status] : 4;
  }

  function sortAttention(list) {
    return list.slice().sort((a, b) => {
      const diff = statusRank(a.status) - statusRank(b.status);
      if (diff !== 0) return diff;
      return String(a.uiLabel || a.name).localeCompare(String(b.uiLabel || b.name));
    });
  }

  function statusTone(status) {
    if (status === "current") return "good";
    if (status === "outdated" || status === "stale") return "warn";
    if (status === "failed") return "bad";
    if (status === "deferred") return "open";
    return "other";
  }

  function isLocalUi(item) {
    if (item.kind === "service") return true;
    try {
      const host = new URL(item.uiUrl).hostname.toLowerCase();
      return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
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
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.setAttribute("aria-label", "Open " + label + " in new tab");
    link.appendChild(el("span", "", text || "Open"));
    link.insertAdjacentHTML("beforeend", OPEN_SVG);
    return link;
  }

  function makeCopyButton(command, label) {
    const btn = el("button", "lc-button lc-button-small", label || "Copy fix");
    btn.type = "button";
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
        const orig = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(() => { btn.textContent = orig; }, 1800);
      } catch {
        btn.textContent = "Copy failed";
        setTimeout(() => { btn.textContent = label || "Copy fix"; }, 1800);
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

  function syncThemeSwitch() {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    themeBtn.setAttribute("aria-checked", isLight ? "false" : "true");
    themeBtn.setAttribute("aria-label", isLight ? "Light mode — switch to dark" : "Dark mode — switch to light");
  }
  syncThemeSwitch();
  themeBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    if (next === "light") document.documentElement.setAttribute("data-theme", "light");
    else document.documentElement.removeAttribute("data-theme");
    try { localStorage.setItem("wotter-theme", next); } catch { /* intentional: localStorage unavailable in private browsing */ }
    syncThemeSwitch();
  });

  function renderAttentionSummary(targets) {
    if (!attentionTextEl) return;
    attentionTextEl.replaceChildren();
    const attention = targets.filter((t) => t.status !== "current");
    const failed = targets.filter((t) => t.status === "failed").length;
    const dot = el("span", "lc-dot");
    dot.setAttribute("aria-hidden", "true");
    dot.setAttribute("data-tone", failed > 0 ? "bad" : attention.length > 0 ? "warn" : "good");
    attentionTextEl.appendChild(dot);
    if (targets.length === 0) {
      attentionTextEl.appendChild(el("span", "", "No managed targets configured."));
      return;
    }
    if (attention.length === 0) {
      attentionTextEl.appendChild(el("span", "", "All " + targets.length + " managed targets current."));
      return;
    }
    const parts = [];
    for (const [key, label] of [["failed", "failed"], ["outdated", "outdated"], ["stale", "stale"], ["deferred", "deferred"], ["unknown", "unknown"]]) {
      const n = targets.filter((t) => t.status === key).length;
      if (n > 0) parts.push(n + " " + label);
    }
    const currentCount = targets.length - attention.length;
    attentionTextEl.appendChild(
      el("span", "", attention.length + " need attention (" + parts.join(", ") + ") · " + currentCount + " current"),
    );
  }

  function renderTaskybaraPause(tp) {
    if (!pauseEl || !tp) return;
    pauseEl.replaceChildren();
    pauseEl.setAttribute("data-state", tp.state);
    if (tp.state === "running") {
      pauseEl.className = "wot-pause-compact";
      pauseEl.appendChild(makeTag("good", "taskybara pause: inactive", "st-quiet"));
      return;
    }
    pauseEl.className = "lc-panel wot-pause-expanded";
    const head = el("header", "lc-panel-head");
    head.appendChild(el("h2", "", "taskybara batch pause"));
    const body = el("div", "lc-panel-body wot-pause-body");
    if (tp.state === "paused") {
      head.appendChild(makeTag("warn", "paused"));
      pauseEl.appendChild(head);
      const list = el("dl", "lc-fact-list");
      for (const [label, value, mono] of [["Reason", tp.reason, false], ["Since", tp.since, true], ["By", tp.by, true]]) {
        list.appendChild(el("dt", "", label));
        list.appendChild(el("dd", mono ? "lc-mono" : "", value));
      }
      body.appendChild(list);
      body.appendChild(makeDisclosure("Registry path", el("span", "lc-mono", tp.registryPath), false));
      pauseEl.appendChild(body);
      return;
    }
    head.appendChild(makeTag("bad", "registry read error"));
    pauseEl.appendChild(head);
    body.appendChild(el("p", "lc-small-print pause-detail", "Could not read tools registry: " + tp.error));
    body.appendChild(makeDisclosure("Registry path", el("span", "lc-mono", tp.registryPath), false));
    pauseEl.appendChild(body);
  }

  ${CLIENT_BRAND_SCRIPT}

  function makeLauncherCell(item) {
    const label = item.uiLabel || item.name;
    const tone = statusTone(item.status);
    const nonCurrent = item.status !== "current";
    const cell = el("article", "lc-flat-cell wot-launch-cell");
    cell.setAttribute("data-target", item.name);
    if (nonCurrent) cell.setAttribute("data-tone", tone);

    const main = el("div", "wot-launch-main");
    const titleRow = el("div", "wot-launch-title");
    const dot = el("span", "lc-dot");
    dot.setAttribute("data-tone", tone);
    dot.setAttribute("aria-hidden", "true");
    titleRow.appendChild(dot);
    appendBrandIdentity(titleRow, item.name, label);
    if (nonCurrent) titleRow.appendChild(makeTag(tone, item.status));
    main.appendChild(titleRow);
    main.appendChild(el("p", "lc-small-print lc-mono wot-launch-addr", displayAddress(item.uiUrl)));
    cell.appendChild(main);
    cell.appendChild(makeOpenLink(item.uiUrl, label, "Open"));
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
    head.appendChild(h2);
    const healthyUi = uiTargets.filter((t) => t.status === "current").length;
    const summaryBits = [];
    if (local.length > 0) summaryBits.push(local.length + " local");
    if (online.length > 0) summaryBits.push(online.length + " online");
    summaryBits.push(healthyUi + "/" + uiTargets.length + " current");
    head.appendChild(el("span", "lc-small-print lc-mono", summaryBits.join(" · ")));
    cockpitEl.appendChild(head);

    if (uiTargets.length === 0) {
      const body = el("div", "lc-panel-body");
      const empty = el("div", "lc-empty-state");
      empty.insertAdjacentHTML("beforeend", EMPTY_SVG);
      empty.appendChild(el("p", "lc-small-print", "No targets declare a uiUrl in this wotter configuration."));
      body.appendChild(empty);
      cockpitEl.appendChild(body);
      return;
    }

    if (local.length > 0) {
      const grid = el("div", "lc-flat-grid wot-local-grid");
      grid.setAttribute("aria-label", "Local dev cockpits");
      for (const item of local) grid.appendChild(makeLauncherCell(item));
      cockpitEl.appendChild(grid);
    }

    if (online.length > 0) {
      const onlineNonCurrent = online.filter((t) => t.status !== "current").length;
      const wrap = el("div", "wot-board-wrap");
      const fold = el("details", "lc-disclosure wot-board-fold");
      const initialOpen = boardManuallyToggled ? boardOpenState : onlineNonCurrent > 0;
      fold.open = initialOpen;
      const summaryText = onlineNonCurrent > 0
        ? "Board & online services · " + onlineNonCurrent + " need attention · " + (online.length - onlineNonCurrent) + " healthy"
        : "Board & online services · " + online.length + " healthy";
      fold.appendChild(el("summary", "", summaryText));
      fold.addEventListener("toggle", () => {
        if (!boardManuallyToggled && fold.open === initialOpen) return;
        boardManuallyToggled = true;
        boardOpenState = fold.open;
      });
      const body = el("div", "lc-disclosure-body");
      const grid = el("div", "lc-flat-grid wot-online-grid");
      for (const item of online) grid.appendChild(makeLauncherCell(item));
      body.appendChild(grid);
      fold.appendChild(body);
      wrap.appendChild(fold);
      cockpitEl.appendChild(wrap);
    }
  }

  ${CLIENT_SECTIONS_SCRIPT}

  function render() {
    if (!lastPayload) return;
    const targets = lastPayload.targets || [];
    renderAttentionSummary(targets);
    renderOverviewStrip(targets);
    renderTaskybaraPause(lastPayload.taskybaraPause);
    renderLauncher(targets);
    renderAttentionSection(targets);
    renderHealthyInventory(targets);
    if (activeDrawerTargetName) {
      const updated = targets.find((t) => t.name === activeDrawerTargetName);
      if (updated) renderDetailDrawerContent(updated);
    }
  }

  async function loadStatus(forceRefresh) {
    refreshBtn.disabled = true;
    try {
      const endpoint = forceRefresh ? "/api/status?refresh=1" : "/api/status";
      const res = await fetch(endpoint, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      lastPayload = await res.json();
      if (errorBoxEl) errorBoxEl.hidden = true;
      const ts = new Date(lastPayload.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      metaEl.textContent = "Read-only · Checked " + ts + " · Poll " + lastPayload.pollIntervalSeconds + "s";
      render();
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      metaEl.textContent = "Status fetch failed";
      if (errorBoxEl && errorDetailEl) {
        errorDetailEl.textContent = "Could not load status from wotter (" + msg + ").";
        errorBoxEl.hidden = false;
      }
    } finally {
      refreshBtn.disabled = false;
    }
  }

  if (retryBtn) retryBtn.addEventListener("click", () => { void loadStatus(true); });
  refreshBtn.addEventListener("click", () => {
    void loadStatus(true);
    if (typeof refreshAvailableCockpits === "function") void refreshAvailableCockpits(true);
  });
  void loadStatus(false);
  setInterval(() => { void loadStatus(false); }, ${UI_AUTO_REFRESH_MS});
`
}
