/**
 * Self-documenting in-app Info Dialog (`lc-info-dialog`) for `wotter` (`SRQ-HRN-109`).
 *
 * Implements Cmoniq's v1.4.0 flat-by-ID Flavor Registry with full breadcrumbs starting with
 * `wotter`, Left live production specimen / Right explanation & clickable Parts split, and
 * two-way `data-part` hover-linking using pure DOM construction (zero `innerHTML`).
 */

export interface WotterInfoFlavorMeta {
  readonly id: string
  readonly project: "wotter"
  readonly kind: "section" | "component" | "leaf"
  readonly coreComponent: string
  readonly name: string
  readonly summary: string
  readonly explanation: string
  readonly anchor: string
  readonly children?: readonly string[]
}

export const WOTTER_INFO_FLAVORS: readonly WotterInfoFlavorMeta[] = [
  {
    id: "wotter.home",
    project: "wotter",
    kind: "section",
    coreComponent: "lc-panel",
    name: "Operator Cockpit",
    summary: "Attention-first view of every local service, board target, and Cmoniq UI on this machine.",
    explanation:
      "wotter's cockpit never mutates targets, services, or the tools registry (its only write action is Create task, which files a rattorney investigation task) and scans top to bottom in priority order: live health counts and batch pause status first, broken or outdated targets next, one-click service launchers third, the System Map fourth, and quiet healthy inventory folded at the bottom.",
    anchor: "#overview-band",
    children: [
      "wotter.overview",
      "wotter.attention",
      "wotter.cockpits",
      "wotter.map",
      "wotter.inventory",
      "wotter.drawer",
    ],
  },
  {
    id: "wotter.overview",
    project: "wotter",
    kind: "leaf",
    coreComponent: "lc-glance-bar",
    name: "Glance Bar & Batch Gate",
    summary: "Icon-backed jump counts of current, attention, and UI targets beside the taskybara batch pause gate.",
    explanation:
      "The glance bar condenses every watched service, MCP server, and health check into icon-backed jump tiles beside the height-matched taskybara batch gate. When taskybara pauses automated batch runs or the registry cannot be read, the gate expands above the bar with reason, timestamp, actor, and registry path.",
    anchor: "#overview-strip",
  },
  {
    id: "wotter.attention",
    project: "wotter",
    kind: "leaf",
    coreComponent: "lc-triage-card",
    name: "Target Triage Cards",
    summary: "Surfaces only failed, outdated, stale, or deferred targets with a highlighted Create task action.",
    explanation:
      "When every target is healthy this section stays completely hidden so nothing competes for focus. Whenever a service drifts, fails a health check, or waits on an active IDE session, its wotter triage card pairs the diagnostic reading plate on the left with status, blast radius, and a highlighted Create task button on the perforated right stub.",
    anchor: "#attention-section",
  },
  {
    id: "wotter.cockpits",
    project: "wotter",
    kind: "leaf",
    coreComponent: "lc-launcher-tile",
    name: "Workspace Launchers",
    summary: "Tactile keycap launchers for local Cmoniq cockpits and board services with live status indicators.",
    explanation:
      "Each launcher tile pairs the service's brand lockup with top-right health telemetry and a hairline mono address footer. Degraded or failed endpoints tint cleanly so problems scan at a glance while one click opens the cockpit with theme and pane state preserved.",
    anchor: "#cockpit",
  },
  {
    id: "wotter.map",
    project: "wotter",
    kind: "leaf",
    coreComponent: "lc-map",
    name: "System Map",
    summary: "Pop-up interface map of installed Cmoniq tools and optional private systems with live Health, connection marks, and opt-in sibling layers.",
    explanation:
      "Opened from the header Map button (or directly from any target card or drawer), the shared Cmoniq interface map shows how installed tools connect, displays wotter's live Health badges and cyclic connection-check marks, and lets you toggle sibling Requirements, Workflows (reqcoon), and Activity (tracehound) layers. When a private overlay exists in ~/.config/cmoniq/map.json, wotter merges it in memory without logging private names; when any layer is unavailable, the map reports 'not available' and clears healthy signs.",
    anchor: "#map-open-btn",
  },
  {
    id: "wotter.inventory",
    project: "wotter",
    kind: "leaf",
    coreComponent: "lc-inventory-group",
    name: "Healthy Inventory",
    summary: "Quiet collapsible category groups of services, MCP servers, and probes with health ratios and build hashes.",
    explanation:
      "Targets that are up to date stay grouped by kind inside collapsed inventory groups so they never drown out real alerts. Each header summarizes its health ratio and composition; expanding reveals brand-aligned rows with truncated build hashes and drawer inspection.",
    anchor: "#inventory-section",
  },
  {
    id: "wotter.drawer",
    project: "wotter",
    kind: "leaf",
    coreComponent: "lc-identity-diff",
    name: "Target Detail Drawer & Identity Ledger",
    summary: "Slide-out technical inspector comparing desired vs observed build identity, dependencies, and CLI commands.",
    explanation:
      "Clicking any target card or inventory row slides open the right-hand detail drawer without leaving the cockpit. Its flat build-identity ledger highlights desired-vs-observed drift alongside upstream dependencies and blocked downstream targets, closing cleanly on Escape or backdrop click.",
    anchor: "#detail-drawer",
  },
]

export const INFO_DIALOG_SCRIPT = `
  // --- Self-documenting In-App Info Dialog (lc-info-dialog v1.4.0) ---
  (() => {
    const triggerBtn = document.getElementById("info-open-btn");
    const layer = document.getElementById("info-modal-layer");
    const scrim = document.getElementById("info-modal-scrim");
    const backBtn = document.getElementById("info-back-btn");
    const closeBtn = document.getElementById("info-close-btn");
    const crumbsNav = document.getElementById("info-breadcrumbs");
    const body = document.getElementById("info-dialog-body");
    if (!triggerBtn || !layer || !scrim || !backBtn || !closeBtn || !crumbsNav || !body) return;

    const FLAVOR_LIST = ${JSON.stringify(WOTTER_INFO_FLAVORS)};
    const FLAVORS = new Map(FLAVOR_LIST.map((entry) => [entry.id, entry]));

    function mk(tag, attrs, children) {
      const node = document.createElement(tag);
      if (attrs) {
        for (const [k, v] of Object.entries(attrs)) {
          if (v === undefined || v === null || v === false) continue;
          if (k === "class") node.className = String(v);
          else node.setAttribute(k, String(v));
        }
      }
      if (children) {
        for (const child of children) {
          if (child === undefined || child === null || child === false) continue;
          node.append(typeof child === "string" ? document.createTextNode(child) : child);
        }
      }
      return node;
    }

    function tagBadge(label, stateClass) {
      return mk("span", { class: "lc-telemetry-tag " + stateClass }, [
        mk("span", { class: "lc-telemetry-led", "aria-hidden": "true" }),
        label,
      ]);
    }

    const SPECIMENS = {
      "wotter.home": () =>
        mk("div", { class: "wot-specimen-stack" }, [
          mk("div", { class: "wot-specimen-row", "data-part": "wotter.overview" }, [
            mk("div", { class: "lc-glance-bar" }, [
              mk("div", { class: "lc-glance-item", "data-tone": "good" }, [mk("span", { class: "lc-glance-copy" }, [mk("span", { class: "lc-glance-val" }, ["12"]), mk("span", { class: "lc-glance-lbl" }, ["Healthy"])])]),
              mk("div", { class: "lc-glance-item", "data-tone": "warn" }, [mk("span", { class: "lc-glance-copy" }, [mk("span", { class: "lc-glance-val" }, ["1"]), mk("span", { class: "lc-glance-lbl" }, ["Attention"])])]),
            ]),
            mk("div", { class: "lc-batch-gate", "data-state": "running" }, [
              mk("span", { class: "lc-dot", "data-tone": "good", "aria-hidden": "true" }),
              mk("span", { class: "lc-batch-gate-compact" }, [
                mk("span", { class: "lc-batch-gate-kicker" }, ["taskybara"]),
                mk("span", { class: "lc-batch-gate-state" }, ["Batch active"]),
              ]),
            ]),
          ]),
          mk("article", { class: "lc-triage-card", "data-tone": "warn", "data-part": "wotter.attention" }, [
            mk("div", { class: "lc-triage-body" }, [
              mk("strong", { class: "lc-triage-title" }, ["pkg-rattorney"]),
              mk("p", { class: "lc-triage-observed" }, ["Compiled dist/ is older than src/"]),
            ]),
            mk("aside", { class: "lc-triage-stub" }, [
              mk("div", { class: "lc-triage-status", "data-tone": "warn" }, [mk("i", { class: "lc-dot", "data-tone": "warn", "aria-hidden": "true" }), mk("span", {}, ["Outdated"])]),
              mk("div", { class: "lc-triage-actions" }, [mk("span", { class: "lc-button lc-button-accent" }, ["Create task"])]),
            ]),
          ]),
          mk("div", { class: "lc-launcher-tile", "data-part": "wotter.cockpits" }, [
            mk("span", { class: "lc-launcher-head" }, [
              mk("span", { class: "lc-launcher-brand" }, [mk("span", { class: "lc-launcher-label" }, ["Workspace Launchers"])]),
              mk("span", { class: "lc-launcher-status", "data-tone": "good" }, [mk("span", { class: "lc-dot", "data-tone": "good", "aria-hidden": "true" })]),
            ]),
            mk("span", { class: "lc-launcher-foot" }, [mk("span", { class: "lc-launcher-meta" }, [mk("span", { class: "lc-launcher-addr" }, ["reqcoon.localhost"])])]),
          ]),
          mk("div", { class: "wot-specimen-row", "data-part": "wotter.map" }, [
            mk("span", { class: "lc-map-badge is-ok", "aria-hidden": "true" }, ["✓"]),
            mk("span", { class: "lc-map-badge is-attention", "aria-hidden": "true" }, ["!"]),
            mk("span", { class: "lc-map-badge is-failed", "aria-hidden": "true" }, ["×"]),
            mk("span", { class: "lc-small-print" }, ["System Map · Health layer"]),
          ]),
          mk("div", { class: "wot-specimen-row", "data-part": "wotter.inventory" }, [
            mk("span", { class: "lc-tally" }, [mk("span", { "data-tone": "good" }, ["6/6 current"])]),
            mk("span", { class: "lc-inventory-sha" }, ["21bab0773eab…"]),
          ]),
          mk("div", { class: "lc-identity-diff", "data-match": "false", "data-part": "wotter.drawer" }, [
            mk("div", { class: "lc-identity-head" }, [mk("span", {}, ["Build identity"]), mk("span", { class: "lc-identity-verdict", "data-tone": "warn" }, ["Drift detected"])]),
            mk("dl", { class: "lc-identity-grid" }, [
              mk("div", { class: "lc-identity-cell" }, [mk("dt", {}, ["Desired"]), mk("dd", {}, ["9f4e2a10c8b1"])]),
              mk("div", { class: "lc-identity-cell is-observed" }, [mk("dt", {}, ["Observed"]), mk("dd", {}, ["45d697bc0033"])]),
            ]),
          ]),
        ]),
      "wotter.overview": () =>
        mk("div", { class: "wot-specimen-stack" }, [
          mk("div", { class: "lc-glance-bar" }, [
            mk("div", { class: "lc-glance-item", "data-tone": "good" }, [mk("span", { class: "lc-glance-copy" }, [mk("span", { class: "lc-glance-val" }, ["14"]), mk("span", { class: "lc-glance-lbl" }, ["Healthy"])])]),
            mk("div", { class: "lc-glance-item", "data-tone": "warn" }, [mk("span", { class: "lc-glance-copy" }, [mk("span", { class: "lc-glance-val" }, ["1"]), mk("span", { class: "lc-glance-lbl" }, ["Attention"])])]),
          ]),
          mk("div", { class: "lc-batch-gate", "data-state": "running" }, [
            mk("span", { class: "lc-dot", "data-tone": "good", "aria-hidden": "true" }),
            mk("span", { class: "lc-batch-gate-compact" }, [mk("span", { class: "lc-batch-gate-kicker" }, ["taskybara"]), mk("span", { class: "lc-batch-gate-state" }, ["Batch active"])]),
          ]),
        ]),
      "wotter.attention": () =>
        mk("article", { class: "lc-triage-card", "data-tone": "bad" }, [
          mk("div", { class: "lc-triage-body" }, [
            mk("strong", { class: "lc-triage-title" }, ["board-outbox"]),
            mk("p", { class: "lc-triage-observed" }, ["HTTP 502 Bad Gateway from health probe"]),
          ]),
          mk("aside", { class: "lc-triage-stub" }, [
            mk("div", { class: "lc-triage-status", "data-tone": "bad" }, [mk("i", { class: "lc-dot", "data-tone": "bad", "aria-hidden": "true" }), mk("span", {}, ["Failed"])]),
            mk("div", { class: "lc-triage-actions" }, [mk("span", { class: "lc-button lc-button-accent" }, ["Create task"])]),
          ]),
        ]),
      "wotter.cockpits": () =>
        mk("div", { class: "lc-launcher-grid" }, [
          mk("div", { class: "lc-launcher-tile" }, [
            mk("span", { class: "lc-launcher-head" }, [
              mk("span", { class: "lc-launcher-brand" }, [mk("span", { class: "lc-launcher-label" }, ["rattorney"])]),
              mk("span", { class: "lc-launcher-status", "data-tone": "good" }, [mk("span", { class: "lc-dot", "data-tone": "good", "aria-hidden": "true" })]),
            ]),
            mk("span", { class: "lc-launcher-foot" }, [mk("span", { class: "lc-launcher-meta" }, [mk("span", { class: "lc-launcher-addr" }, ["rattorney.localhost"]), mk("span", { class: "lc-launcher-role" }, ["Tasks"])])]),
          ]),
        ]),
      "wotter.map": () =>
        mk("div", { class: "wot-specimen-stack" }, [
          mk("div", { class: "wot-specimen-row" }, [
            mk("span", { class: "lc-map-badge is-ok", "aria-hidden": "true" }, ["✓"]),
            mk("span", { class: "lc-map-badge is-attention", "aria-hidden": "true" }, ["!"]),
            mk("span", { class: "lc-map-badge is-failed", "aria-hidden": "true" }, ["×"]),
            mk("span", { class: "lc-small-print" }, ["In order · Needs attention · Failed"]),
          ]),
        ]),
      "wotter.inventory": () =>
        mk("div", { class: "wot-specimen-stack" }, [
          mk("div", { class: "lc-row lc-inventory-row" }, [
            mk("span", { class: "lc-row-main" }, [mk("span", { class: "lc-row-name lc-mono" }, ["Local Services"]), mk("span", { class: "lc-row-detail" }, ["6/6 current · collapsed when healthy"])]),
            mk("span", { class: "lc-inventory-sha" }, ["644e619b3040…"]),
          ]),
        ]),
      "wotter.drawer": () =>
        mk("div", { class: "lc-identity-diff", "data-match": "false" }, [
          mk("div", { class: "lc-identity-head" }, [mk("span", {}, ["Build identity"]), mk("span", { class: "lc-identity-verdict", "data-tone": "warn" }, ["Drift detected"])]),
          mk("dl", { class: "lc-identity-grid" }, [
            mk("div", { class: "lc-identity-cell" }, [mk("dt", {}, ["Desired"]), mk("dd", {}, ["9f4e2a10c8b1"])]),
            mk("div", { class: "lc-identity-cell is-observed" }, [mk("dt", {}, ["Observed"]), mk("dd", {}, ["45d697bc0033"])]),
          ]),
        ]),
    };

    const MINIS = {
      "wotter.overview": () => mk("span", { class: "lc-count", "data-tone": "good" }, ["14 OK"]),
      "wotter.attention": () => tagBadge("OUTDATED", "st-stale"),
      "wotter.cockpits": () => mk("span", { class: "lc-dot", "data-tone": "good", "aria-hidden": "true" }),
      "wotter.map": () => mk("span", { class: "lc-map-badge is-ok", "aria-hidden": "true" }, ["✓"]),
      "wotter.inventory": () => tagBadge("CURRENT", "st-aligned"),
      "wotter.drawer": () => mk("span", { class: "lc-meta-chip" }, [mk("strong", {}, ["SHA"]), mk("span", {}, ["diff"])]),
    };

    let trail = ["wotter.home"];
    let lastTrigger = triggerBtn;

    function setLinkedHover(partId) {
      for (const n of body.querySelectorAll(".is-linked-hover")) n.classList.remove("is-linked-hover");
      if (!partId) return;
      for (const n of body.querySelectorAll('[data-part="' + partId + '"], [data-drill-id="' + partId + '"]')) {
        n.classList.add("is-linked-hover");
      }
    }

    function render() {
      const active = FLAVORS.get(trail[trail.length - 1] || "wotter.home") || FLAVORS.get("wotter.home");
      if (!active) return;
      backBtn.hidden = trail.length <= 1;
      crumbsNav.replaceChildren();
      const rootBtn = mk("button", { class: "lc-info-crumb", type: "button" }, [active.project]);
      rootBtn.addEventListener("click", () => { trail = ["wotter.home"]; render(); });
      crumbsNav.append(rootBtn);

      trail.forEach((id, idx) => {
        const entry = FLAVORS.get(id);
        if (!entry) return;
        crumbsNav.append(mk("span", { class: "lc-info-crumb-sep", "aria-hidden": "true" }, ["/"]));
        const isCurrent = idx === trail.length - 1;
        const crumb = mk("button", {
          class: isCurrent ? "lc-info-crumb is-current" : "lc-info-crumb",
          type: "button",
          "aria-current": isCurrent ? "page" : undefined,
        }, [entry.name]);
        if (!isCurrent) {
          crumb.addEventListener("click", () => { trail = trail.slice(0, idx + 1); render(); });
        }
        crumbsNav.append(crumb);
      });

      const buildSpec = SPECIMENS[active.id] || SPECIMENS["wotter.home"];
      const stage = mk("div", { class: "lc-specimen-stage lc-specimen-stage-large" }, [buildSpec()]);
      for (const region of stage.querySelectorAll("[data-part]")) {
        const partId = region.getAttribute("data-part");
        if (!partId || !FLAVORS.has(partId)) continue;
        region.addEventListener("mouseenter", () => setLinkedHover(partId));
        region.addEventListener("mouseleave", () => setLinkedHover(null));
        region.addEventListener("click", (evt) => {
          evt.stopPropagation();
          trail = [...trail, partId];
          render();
        });
      }

      const explain = mk("div", { class: "lc-info-explain-pane" }, [
        mk("div", { class: "lc-info-meta-row" }, [
          mk("span", { class: "lc-specimen-core" }, [active.coreComponent]),
          mk("span", { class: "lc-specimen-anchor" }, [active.anchor]),
        ]),
        mk("p", { class: "lc-info-prose" }, [active.explanation]),
      ]);

      const children = (active.children || []).map((id) => FLAVORS.get(id)).filter(Boolean);
      if (children.length > 0) {
        explain.append(mk("h3", { class: "lc-parts-heading" }, ["Parts inside " + active.name]));
        const list = mk("ul", { class: "lc-parts-list" });
        for (const child of children) {
          const buildMini = MINIS[child.id] || SPECIMENS[child.id];
          const link = mk("button", { class: "lc-part-link", type: "button", "data-drill-id": child.id }, [
            mk("span", { class: "lc-part-mini", "aria-hidden": "true" }, [buildMini ? buildMini() : child.name]),
            mk("span", { class: "lc-part-copy" }, [
              mk("span", { class: "lc-part-head" }, [
                mk("span", { class: "lc-part-name" }, [child.name]),
                mk("span", { class: "lc-specimen-core" }, [child.coreComponent]),
              ]),
              mk("span", { class: "lc-part-role" }, [child.summary]),
            ]),
            mk("span", { class: "lc-part-go", "aria-hidden": "true" }, ["›"]),
          ]);
          link.addEventListener("mouseenter", () => setLinkedHover(child.id));
          link.addEventListener("mouseleave", () => setLinkedHover(null));
          link.addEventListener("focus", () => setLinkedHover(child.id));
          link.addEventListener("blur", () => setLinkedHover(null));
          link.addEventListener("click", () => { trail = [...trail, child.id]; render(); });
          list.append(mk("li", {}, [link]));
        }
        explain.append(list);
      }

      body.replaceChildren(
        mk("div", { class: "lc-info-split" }, [
          mk("div", { class: "lc-info-specimen-pane" }, [
            stage,
            mk("p", { class: "lc-specimen-hint" }, [
              children.length > 0
                ? "Hover or click a part in the preview or list to inspect it."
                : "Live Ligne Claire component rendered with production tokens.",
            ]),
          ]),
          explain,
        ]),
      );
    }

    function close() {
      layer.hidden = true;
      triggerBtn.setAttribute("aria-expanded", "false");
      if (lastTrigger && typeof lastTrigger.focus === "function") lastTrigger.focus();
    }

    function open(flavorId) {
      if (document.activeElement instanceof HTMLElement) lastTrigger = document.activeElement;
      trail = !flavorId || flavorId === "wotter.home" ? ["wotter.home"] : ["wotter.home", flavorId];
      render();
      layer.hidden = false;
      triggerBtn.setAttribute("aria-expanded", "true");
      closeBtn.focus();
    }

    backBtn.addEventListener("click", () => {
      if (trail.length > 1) {
        trail = trail.slice(0, -1);
        render();
      }
    });
    closeBtn.addEventListener("click", close);
    scrim.addEventListener("click", close);
    triggerBtn.addEventListener("click", () => open("wotter.home"));
    window.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape" && !layer.hidden) {
        evt.preventDefault();
        evt.stopImmediatePropagation();
        close();
      }
    }, true);
  })();
`
