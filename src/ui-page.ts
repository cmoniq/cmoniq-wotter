import { renderTaskybaraPauseInnerHtml, type TaskybaraPauseSnapshot } from "./taskybara-pause.js"
import { COCKPIT_SWITCHER_SCRIPT } from "./ui-cockpit-switcher.js"
import { OPEN_EXTERNAL_SVG, renderCockpitInnerHtml, type CockpitUiEntry } from "./ui-cockpit.js"
import { PAGE_STYLES } from "./ui-styles.js"

/** Client-side auto-refresh interval in milliseconds. */
export const UI_AUTO_REFRESH_MS = 15_000

const PAGE_SCRIPT = `
(() => {
  const OPEN_SVG = ${JSON.stringify(OPEN_EXTERNAL_SVG)};
  const GROUPS = [
    ["service", "Local Services"], ["mcp-server", "MCP Servers"], ["health-check", "Health Checks"],
    ["npm-package", "Installed Cmoniq CLIs"], ["package-build", "DevOps Package Builds"],
    ["ide-plugin-slot", "IDE Plugin Slots"], ["skills-rizzplay", "Skills & Rizzplays"],
  ];
  const FILTERS = [
    ["all", "All"], ["attention", "Needs attention"], ["ui", "UI services"], ["service", "Services"],
    ["mcp-server", "MCP servers"], ["health-check", "Health checks"], ["npm-package", "CLIs"],
    ["package-build", "Packages"], ["other", "Slots & decks"],
  ];
  let activeFilter = "all";
  let lastPayload = null;

  const savedTheme = localStorage.getItem("wotter-theme");
  if (savedTheme === "light") document.documentElement.setAttribute("data-theme", "light");

  const themeBtn = document.getElementById("theme-btn");
  const refreshBtn = document.getElementById("refresh-btn");
  const metaEl = document.getElementById("meta");
  const cockpitEl = document.getElementById("cockpit");
  const pauseEl = document.getElementById("taskybara-pause");
  const summaryEl = document.getElementById("summary");
  const filtersEl = document.getElementById("filters");
  const groupsEl = document.getElementById("groups");

  function statusTone(status) {
    if (status === "current") return "good";
    if (status === "outdated" || status === "stale") return "warn";
    if (status === "failed") return "bad";
    if (status === "deferred") return "open";
    return "other";
  }

  function syncThemeLabel() {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    themeBtn.textContent = isLight ? "Dark stock" : "Light stock";
  }
  syncThemeLabel();

  themeBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    if (next === "light") document.documentElement.setAttribute("data-theme", "light");
    else document.documentElement.removeAttribute("data-theme");
    localStorage.setItem("wotter-theme", next);
    syncThemeLabel();
  });

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function makeTag(tone, text) {
    const tag = el("span", "lc-telemetry-tag", text);
    if (tone) tag.setAttribute("data-tone", tone);
    return tag;
  }

  function displayAddress(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const path = parsed.pathname === "/" ? "" : parsed.pathname;
      return parsed.host + path;
    } catch {
      return rawUrl;
    }
  }

  function makeOpenLink(url, label) {
    const link = el("a", "lc-docs-link");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.setAttribute("aria-label", "Open " + label + " in new tab");
    link.appendChild(el("span", "", "Open"));
    link.insertAdjacentHTML("beforeend", OPEN_SVG);
    return link;
  }

  function renderCockpit(targets) {
    if (!cockpitEl) return;
    const uiTargets = targets.filter((t) => typeof t.uiUrl === "string" && t.uiUrl.length > 0);
    cockpitEl.replaceChildren();
    const head = el("header", "lc-panel-head");
    const h2 = el("h2", "", "Service Cockpit");
    h2.id = "cockpit-heading";
    head.appendChild(h2);
    const healthyCount = uiTargets.filter((t) => t.status === "current").length;
    head.appendChild(el("span", "lc-small-print lc-mono", healthyCount + "/" + uiTargets.length + " current"));
    cockpitEl.appendChild(head);

    if (uiTargets.length === 0) {
      const body = el("div", "lc-panel-body");
      const empty = el("div", "lc-empty-state");
      empty.appendChild(el("p", "lc-small-print", "No targets declare a uiUrl in this wotter configuration."));
      body.appendChild(empty);
      cockpitEl.appendChild(body);
      return;
    }

    const body = el("div", "lc-panel-body cockpit-body");
    const buckets = [
      ["Local UIs", uiTargets.filter((t) => t.kind === "service"), "Local"],
      ["Online UIs", uiTargets.filter((t) => t.kind !== "service"), "Online"],
    ];
    for (const [title, list, scopeLabel] of buckets) {
      if (list.length === 0) continue;
      const section = el("div", "cockpit-group");
      section.appendChild(el("h3", "lc-group-label", title + " (" + list.length + ")"));
      const grid = el("div", "cockpit-grid");
      for (const item of list) {
        const label = item.uiLabel || item.name;
        const card = el("article", "lc-card is-compact cockpit-card-inner");
        card.setAttribute("data-target", item.name);

        const cardHead = el("div", "lc-card-head");
        const meta = el("div", "cockpit-card-meta");
        meta.appendChild(el("h4", "", label));
        meta.appendChild(el("span", "lc-small-print lc-mono", item.name + " · " + displayAddress(item.uiUrl)));
        cardHead.appendChild(meta);
        cardHead.appendChild(makeTag(statusTone(item.status), item.status));
        card.appendChild(cardHead);

        if (item.status !== "current" && item.reason) {
          card.appendChild(el("p", "lc-small-print lc-mono wot-reason", item.reason));
        }

        const foot = el("div", "lc-card-foot");
        foot.appendChild(el("span", "lc-kind-badge is-quiet", scopeLabel));
        foot.appendChild(makeOpenLink(item.uiUrl, label));
        card.appendChild(foot);
        grid.appendChild(card);
      }
      section.appendChild(grid);
      body.appendChild(section);
    }
    cockpitEl.appendChild(body);
  }

  function renderFilters() {
    filtersEl.replaceChildren();
    for (const [id, label] of FILTERS) {
      const btn = el("button", "lc-button" + (activeFilter === id ? " lc-button-primary" : ""), label);
      btn.type = "button";
      btn.setAttribute("aria-pressed", activeFilter === id ? "true" : "false");
      btn.addEventListener("click", () => { activeFilter = id; render(); });
      filtersEl.appendChild(btn);
    }
  }

  function matchesFilter(target) {
    if (activeFilter === "all") return true;
    if (activeFilter === "attention") return target.status !== "current";
    if (activeFilter === "ui") return typeof target.uiUrl === "string" && target.uiUrl.length > 0;
    if (activeFilter === "other") return target.kind === "ide-plugin-slot" || target.kind === "skills-rizzplay";
    return target.kind === activeFilter;
  }

  function renderTaskybaraPause(tp) {
    if (!pauseEl || !tp) return;
    pauseEl.replaceChildren();
    const head = el("header", "lc-panel-head");
    head.appendChild(el("h2", "", "taskybara batch pause"));
    const body = el("div", "lc-panel-body");
    if (tp.state === "paused") {
      head.appendChild(makeTag("warn", "paused"));
      pauseEl.appendChild(head);
      const list = el("dl", "lc-fact-list");
      for (const [label, value, mono] of [
        ["Reason", tp.reason, false],
        ["Since", tp.since, true],
        ["By", tp.by, true],
      ]) {
        const item = el("div");
        item.appendChild(el("dt", "", label));
        item.appendChild(el("dd", mono ? "lc-mono" : "", value));
        list.appendChild(item);
      }
      body.appendChild(list);
      pauseEl.appendChild(body);
      return;
    }
    if (tp.state === "error") {
      head.appendChild(makeTag("bad", "registry read error"));
      pauseEl.appendChild(head);
      body.appendChild(
        el("p", "lc-small-print pause-detail", "Could not read tools registry at " + tp.registryPath + ": " + tp.error),
      );
      pauseEl.appendChild(body);
      return;
    }
    head.appendChild(makeTag("good", "inactive"));
    pauseEl.appendChild(head);
    body.appendChild(el("p", "lc-small-print pause-detail", "No global batch pause active in " + tp.registryPath + "."));
    pauseEl.appendChild(body);
  }

  function render() {
    renderFilters();
    if (!lastPayload) return;
    const targets = lastPayload.targets || [];
    renderCockpit(targets);
    renderTaskybaraPause(lastPayload.taskybaraPause);

    const counts = { current: 0, outdated: 0, stale: 0, deferred: 0, failed: 0, unknown: 0 };
    for (const t of targets) counts[t.status] = (counts[t.status] || 0) + 1;

    summaryEl.replaceChildren();
    const cards = [
      ["Total", String(targets.length), ""],
      ["Current", String(counts.current), "good"],
      ["Outdated", String(counts.outdated), "warn"],
      ["Stale", String(counts.stale), "warn"],
      ["Deferred", String(counts.deferred), "open"],
      ["Failed", String(counts.failed), "bad"],
      ["Unknown", String(counts.unknown), "other"],
    ];
    for (const [label, value, tone] of cards) {
      const card = el("div", "lc-kpi");
      if (tone) card.setAttribute("data-tone", tone);
      card.appendChild(el("span", "lc-kpi-lbl", label));
      card.appendChild(el("span", "lc-kpi-val", value));
      summaryEl.appendChild(card);
    }

    groupsEl.replaceChildren();
    let renderedRows = 0;
    for (const [kind, title] of GROUPS) {
      const items = targets.filter((t) => t.kind === kind && matchesFilter(t));
      if (items.length === 0) continue;
      renderedRows += items.length;
      const box = el("section", "lc-panel");
      const head = el("header", "lc-panel-head");
      head.appendChild(el("h2", "", title));
      head.appendChild(el("span", "lc-small-print lc-mono", items.length + " target(s)"));
      box.appendChild(head);

      const wrap = el("div", "table-wrap");
      const table = el("table", "wot-table");
      const thead = el("thead");
      const hrow = el("tr");
      for (const col of ["wotter target", "Status", "Desired", "Observed", "Detail"]) {
        const th = el("th", "lc-small-print lc-mono", col);
        th.scope = "col";
        hrow.appendChild(th);
      }
      thead.appendChild(hrow);
      table.appendChild(thead);

      const tbody = el("tbody");
      for (const item of items) {
        const tr = el("tr");
        const nameTd = el("td");
        const nameCell = el("div", "target-cell");
        nameCell.appendChild(el("span", "lc-mono", item.name));
        if (typeof item.uiUrl === "string" && item.uiUrl.length > 0) {
          nameCell.appendChild(makeOpenLink(item.uiUrl, item.uiLabel || item.name));
        }
        nameTd.appendChild(nameCell);
        tr.appendChild(nameTd);

        const stTd = el("td");
        stTd.appendChild(makeTag(statusTone(item.status), item.status));
        tr.appendChild(stTd);
        tr.appendChild(el("td", "lc-mono", item.desiredIdentity || "-"));
        tr.appendChild(el("td", "lc-mono", item.observedIdentity || "-"));
        tr.appendChild(el("td", "lc-small-print wot-reason", item.reason || ""));
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      box.appendChild(wrap);
      groupsEl.appendChild(box);
    }
    if (renderedRows === 0) {
      const box = el("div", "lc-panel");
      const body = el("div", "lc-panel-body");
      const empty = el("div", "lc-empty-state");
      empty.appendChild(el("p", "lc-small-print", "No wotter targets match this filter."));
      body.appendChild(empty);
      box.appendChild(body);
      groupsEl.appendChild(box);
    }
  }

  async function loadStatus() {
    refreshBtn.disabled = true;
    try {
      const res = await fetch("/api/status", { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      lastPayload = await res.json();
      const ts = new Date(lastPayload.checkedAt).toLocaleTimeString();
      metaEl.textContent = "Read-only · Checked " + ts + " · Poll " + lastPayload.pollIntervalSeconds + "s";
      render();
    } catch (err) {
      metaEl.textContent = "Status fetch failed: " + (err && err.message ? err.message : String(err));
    } finally {
      refreshBtn.disabled = false;
    }
  }

  ${COCKPIT_SWITCHER_SCRIPT}

  refreshBtn.addEventListener("click", () => {
    loadStatus();
    void refreshAvailableCockpits(true);
  });
  loadStatus();
  void refreshAvailableCockpits(false);
  setInterval(loadStatus, ${UI_AUTO_REFRESH_MS});
})();
`

/** Render the lean single-page read-only Service Cockpit & Status Dashboard styled from canonical Ligne Claire components. */
export function renderStatusPage(
  tokenCss: string,
  initialPause?: TaskybaraPauseSnapshot,
  initialCockpitEntries: readonly CockpitUiEntry[] = [],
): string {
  const initialPauseHtml = initialPause ? renderTaskybaraPauseInnerHtml(initialPause) : ""
  const initialCockpitHtml = renderCockpitInnerHtml(initialCockpitEntries)
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>wotter — service cockpit &amp; status</title>
  <style>
${tokenCss}
${PAGE_STYLES}
  </style>
</head>
<body class="lc-drafting-grid">
  <main class="shell">
    <header class="lc-top-bar wot-topbar">
      <div class="lc-bar-name">
        <h1>wotter</h1>
        <span id="meta" class="lc-small-print lc-mono" aria-live="polite">Loading status...</span>
      </div>
      <div class="controls">
        <div class="cockpit-switch-anchor">
          <button id="cockpits-menu-btn" class="lc-button" type="button" aria-expanded="false" aria-controls="cockpits-popover" hidden>
            <span>Cockpits</span>
            <span id="cockpits-count" class="lc-count" hidden>0</span>
          </button>
          <div id="cockpits-popover" class="lc-popover cockpit-switch-popover" hidden>
            <div class="cockpit-switch-head">
              <span class="lc-group-label">Live cockpits</span>
              <button id="cockpits-palette-trigger" class="lc-button lc-button-small" type="button" title="Open quick-jump palette (Ctrl+K)"><kbd class="lc-kbd">Ctrl+K</kbd></button>
            </div>
            <nav id="cockpit-links" class="lc-row-list cockpit-switch-list" aria-label="Live Cmoniq cockpits"></nav>
          </div>
        </div>
        <button id="refresh-btn" class="lc-button" type="button">Refresh</button>
        <button id="theme-btn" class="lc-button" type="button">Light stock</button>
      </div>
    </header>
    <section id="cockpit" class="lc-panel" aria-labelledby="cockpit-heading">${initialCockpitHtml}</section>
    <section id="taskybara-pause" class="lc-panel" aria-label="taskybara batch pause">${initialPauseHtml}</section>
    <section id="summary" class="summary" aria-label="Status summary"></section>
    <nav id="filters" class="filters" aria-label="Filter wotter targets"></nav>
    <div id="groups" class="groups-stack"></div>
  </main>
  <dialog id="cockpits-palette" class="lc-dialog cockpit-switch-dialog" aria-labelledby="cockpits-palette-title">
    <header class="lc-panel-head">
      <h2 id="cockpits-palette-title">Jump to cockpit</h2>
      <button id="cockpits-palette-close" class="lc-button lc-button-small" type="button">Close</button>
    </header>
    <div class="lc-dialog-body cockpit-switch-dialog-body">
      <label class="sr-only" for="cockpits-palette-search">Filter live cockpits</label>
      <input id="cockpits-palette-search" class="lc-input" type="search" placeholder="Filter live cockpits…" autocomplete="off">
      <nav id="cockpits-palette-list" class="lc-row-list cockpit-switch-list" aria-label="Filtered live cockpits"></nav>
      <p id="cockpits-palette-empty" class="lc-small-print" hidden></p>
    </div>
    <div class="lc-dialog-foot">
      <span class="lc-small-print"><kbd class="lc-kbd">↑↓</kbd> select · <kbd class="lc-kbd">↵</kbd> open in tab · <kbd class="lc-kbd">Esc</kbd> close</span>
    </div>
  </dialog>
  <script>
${PAGE_SCRIPT}
  </script>
</body>
</html>
`
}
