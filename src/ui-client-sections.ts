/**
 * Client-side browser script fragment for wotter Layout A's Needs Attention triage block,
 * collapsed Healthy Inventory fold-cards, and slide-over Target Detail Drawer.
 *
 * Consumed inside the IIFE produced by `ui-client-script.ts` (expects `el`, `makeTag`,
 * `makeOpenLink`, `makeCopyButton`, `makeDisclosure`, `sortAttention`, `statusTone`,
 * `displayAddress`, `remediationCommand`, `GROUPS`, `KIND_LABEL`, `EMPTY_SVG`, DOM refs,
 * and shared state `openInventoryKinds`, `activeDrawerTargetName`, `lastDrawerTrigger`).
 */
export const CLIENT_SECTIONS_SCRIPT = `
  function scrollToElement(node) {
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function renderOverviewStrip(targets) {
    if (!overviewStripEl) return;
    overviewStripEl.replaceChildren();
    if (targets.length === 0) {
      overviewStripEl.hidden = true;
      return;
    }
    overviewStripEl.hidden = false;

    const attention = targets.filter((t) => t.status !== "current");
    const failed = targets.filter((t) => t.status === "failed").length;
    const healthy = targets.length - attention.length;
    const uiTargets = targets.filter((t) => typeof t.uiUrl === "string" && t.uiUrl.length > 0);
    const localUis = uiTargets.filter((t) => isLocalUi(t));
    const onlineUis = uiTargets.filter((t) => !isLocalUi(t));
    const serviceGroup = targets.filter((t) => t.kind === "service" || t.kind === "mcp-server");
    const buildGroup = targets.filter((t) => t.kind === "package-build" || t.kind === "skills-rizzplay" || t.kind === "ide-plugin-slot" || t.kind === "npm-package");

    function groupTone(list) {
      if (list.some((t) => t.status === "failed")) return "bad";
      if (list.some((t) => t.status !== "current")) return "warn";
      return "";
    }

    function addCell(value, label, tone, onClick) {
      const btn = el("button", "lc-summary-item");
      btn.type = "button";
      if (tone) btn.setAttribute("data-tone", tone);
      btn.appendChild(el("span", "lc-summary-value", value));
      btn.appendChild(el("span", "lc-summary-label", label));
      btn.addEventListener("click", onClick);
      overviewStripEl.appendChild(btn);
    }

    addCell(
      String(attention.length),
      attention.length === 1 ? "Needs attention" : "Need attention",
      failed > 0 ? "bad" : attention.length > 0 ? "warn" : "good",
      () => scrollToElement(attention.length > 0 ? attentionSectionEl : cockpitEl),
    );
    addCell(healthy + "/" + targets.length, "Healthy", "good", () => scrollToElement(inventorySectionEl));
    if (localUis.length > 0) {
      const localOk = localUis.filter((t) => t.status === "current").length;
      addCell(localOk + "/" + localUis.length, "Local UIs", groupTone(localUis), () => scrollToElement(cockpitEl));
    }
    if (onlineUis.length > 0) {
      const onlineOk = onlineUis.filter((t) => t.status === "current").length;
      addCell(onlineOk + "/" + onlineUis.length, "Board & Online", groupTone(onlineUis), () => {
        boardManuallyToggled = true;
        boardOpenState = true;
        renderLauncher(targets);
        const fold = cockpitEl ? cockpitEl.querySelector(".wot-board-fold") : null;
        scrollToElement(fold || cockpitEl);
      });
    }
    if (serviceGroup.length > 0) {
      const svcOk = serviceGroup.filter((t) => t.status === "current").length;
      addCell(svcOk + "/" + serviceGroup.length, "Services & MCP", groupTone(serviceGroup), () => {
        openInventoryKinds.add("service");
        openInventoryKinds.add("mcp-server");
        renderHealthyInventory(targets);
        scrollToElement(inventorySectionEl);
      });
    }
    if (buildGroup.length > 0) {
      const bldOk = buildGroup.filter((t) => t.status === "current").length;
      addCell(bldOk + "/" + buildGroup.length, "Builds & Decks", groupTone(buildGroup), () => {
        openInventoryKinds.add("package-build");
        openInventoryKinds.add("skills-rizzplay");
        openInventoryKinds.add("ide-plugin-slot");
        renderHealthyInventory(targets);
        scrollToElement(inventorySectionEl);
      });
    }
  }

  function renderAttentionSection(targets) {
    if (!attentionSectionEl) return;
    const attention = sortAttention(targets.filter((t) => t.status !== "current"));
    attentionSectionEl.replaceChildren();
    if (attention.length === 0) {
      attentionSectionEl.hidden = true;
      return;
    }
    attentionSectionEl.hidden = false;
    const hasFailed = attention.some((t) => t.status === "failed");

    const head = el("header", "lc-panel-head");
    const h2 = el("h2", "wot-head-inline");
    h2.appendChild(el("span", "", "Needs Attention"));
    const count = el("span", "lc-count", String(attention.length));
    count.setAttribute("data-tone", hasFailed ? "bad" : "warn");
    h2.appendChild(count);
    head.appendChild(h2);
    head.appendChild(el("span", "lc-small-print", "Read-only · copy CLI command to resolve"));
    attentionSectionEl.appendChild(head);

    const list = el("ul", "lc-row-list wot-attn-list");
    for (const item of attention) {
      const li = el("li", "wot-attn-item");
      const top = el("div", "wot-attn-top");
      const idGroup = el("div", "wot-attn-id");
      idGroup.appendChild(el("strong", "lc-mono wot-attn-name", item.name));
      idGroup.appendChild(el("span", "lc-kind-badge is-quiet", KIND_LABEL[item.kind] || item.kind));
      idGroup.appendChild(makeTag(statusTone(item.status), item.status));
      top.appendChild(idGroup);

      const topActions = el("div", "wot-attn-actions");
      if (typeof item.uiUrl === "string" && item.uiUrl.length > 0) {
        topActions.appendChild(makeOpenLink(item.uiUrl, item.uiLabel || item.name, "Open"));
      }
      const inspectBtn = el("button", "lc-button lc-button-small", "Inspect");
      inspectBtn.type = "button";
      inspectBtn.addEventListener("click", () => openDetailDrawer(item, inspectBtn));
      topActions.appendChild(inspectBtn);
      top.appendChild(topActions);
      li.appendChild(top);

      if (item.reason) {
        li.appendChild(el("p", "wot-attn-reason", item.reason));
      }

      const cmd = remediationCommand(item);
      const fixRow = el("div", "wot-attn-fix");
      fixRow.appendChild(el("code", "lc-text-well is-inline lc-mono wot-fix-cmd", cmd));
      fixRow.appendChild(makeCopyButton(cmd, "Copy fix"));
      li.appendChild(fixRow);
      list.appendChild(li);
    }
    attentionSectionEl.appendChild(list);
  }

  function renderHealthyInventory(targets) {
    if (!inventorySectionEl) return;
    const healthy = targets.filter((t) => t.status === "current");
    inventorySectionEl.replaceChildren();

    const populated = GROUPS.map(([kind, title]) => ({
      kind,
      title,
      items: healthy.filter((t) => t.kind === kind).sort((a, b) => a.name.localeCompare(b.name)),
    })).filter((g) => g.items.length > 0);

    const headRow = el("div", "wot-inv-head");
    const headingWrap = el("div", "lc-section-head");
    headingWrap.appendChild(el("h2", "lc-group-label", "Healthy Inventory"));
    headingWrap.appendChild(el("span", "lc-small-print lc-mono", healthy.length + " current · collapsed by default"));
    headRow.appendChild(headingWrap);

    if (populated.length > 0) {
      const allOpen = populated.every((g) => openInventoryKinds.has(g.kind));
      const toggleAllBtn = el("button", "lc-text-button", allOpen ? "Collapse all" : "Expand all");
      toggleAllBtn.type = "button";
      toggleAllBtn.addEventListener("click", () => {
        if (allOpen) openInventoryKinds.clear();
        else for (const g of populated) openInventoryKinds.add(g.kind);
        renderHealthyInventory(targets);
      });
      headRow.appendChild(toggleAllBtn);
    }
    inventorySectionEl.appendChild(headRow);

    if (populated.length === 0) {
      const empty = el("div", "lc-empty-state");
      empty.insertAdjacentHTML("beforeend", EMPTY_SVG);
      empty.appendChild(el("p", "lc-small-print", targets.length === 0 ? "No managed targets configured." : "All managed targets currently need attention above."));
      inventorySectionEl.appendChild(empty);
      return;
    }

    const stack = el("div", "wot-inv-stack");
    for (const { kind, title, items } of populated) {
      const fold = el("details", "lc-fold-card lc-attn-quiet wot-inv-fold");
      fold.dataset.kind = kind;
      if (openInventoryKinds.has(kind)) fold.open = true;
      fold.addEventListener("toggle", () => {
        if (fold.open) openInventoryKinds.add(kind);
        else openInventoryKinds.delete(kind);
      });

      const summary = el("summary", "");
      const summaryInner = el("span", "wot-inv-summary");
      summaryInner.appendChild(el("span", "", title));
      summaryInner.appendChild(el("span", "lc-small-print lc-mono", items.length + " current"));
      summary.appendChild(summaryInner);
      fold.appendChild(summary);

      const body = el("div", "lc-fold-card-body wot-inv-body");
      const list = el("ul", "lc-row-list");
      for (const item of items) {
        const li = el("li", "");
        const rowBtn = el("button", "lc-row wot-inv-row");
        rowBtn.type = "button";
        const main = el("span", "lc-row-main");
        main.appendChild(el("span", "lc-row-name lc-mono", item.name));
        if (item.reason) main.appendChild(el("span", "lc-row-detail", item.reason));
        rowBtn.appendChild(main);
        const right = el("span", "wot-inv-row-meta");
        if (item.observedIdentity && item.observedIdentity !== "-") {
          const shortId = item.observedIdentity.length > 14 ? item.observedIdentity.slice(0, 12) + "…" : item.observedIdentity;
          right.appendChild(el("span", "lc-small-print lc-mono", shortId));
        }
        right.appendChild(el("span", "lc-small-print", "Details"));
        rowBtn.appendChild(right);
        rowBtn.addEventListener("click", () => openDetailDrawer(item, rowBtn));
        li.appendChild(rowBtn);
        list.appendChild(li);
      }
      body.appendChild(list);
      fold.appendChild(body);
      stack.appendChild(fold);
    }
    inventorySectionEl.appendChild(stack);
  }

  function renderDetailDrawerContent(item) {
    if (!detailTitle || !detailBadges || !detailBody) return;
    const brand = resolveBrandSpec(item.name, item.uiLabel);
    detailTitle.replaceChildren();
    if (brand.kind === "lockup" && brand.slug) {
      const mark = document.createElement("img");
      mark.className = "wot-drawer-mark";
      mark.src = "/assets/brands/mark-" + brand.slug + ".svg";
      mark.alt = "";
      mark.width = 24;
      mark.height = 24;
      detailTitle.appendChild(mark);
    }
    detailTitle.appendChild(document.createTextNode(item.uiLabel && item.uiLabel !== item.name ? item.uiLabel : item.name));
    detailBadges.replaceChildren();
    detailBadges.appendChild(makeTag(statusTone(item.status), item.status));
    detailBadges.appendChild(el("span", "lc-kind-badge is-quiet", KIND_LABEL[item.kind] || item.kind));

    detailBody.replaceChildren();
    const facts = el("dl", "lc-fact-list");
    facts.appendChild(el("dt", "", "Target"));
    facts.appendChild(el("dd", "lc-mono", item.name));
    facts.appendChild(el("dt", "", "Status"));
    facts.appendChild(el("dd", "", item.reason || item.status));
    if (item.uiUrl) {
      facts.appendChild(el("dt", "", "Endpoint"));
      const dd = el("dd", "wot-drawer-endpoint");
      dd.appendChild(makeOpenLink(item.uiUrl, item.uiLabel || item.name, displayAddress(item.uiUrl)));
      facts.appendChild(dd);
    }
    detailBody.appendChild(facts);

    const cmd = remediationCommand(item);
    const cmdBlock = el("div", "wot-drawer-block");
    cmdBlock.appendChild(el("p", "lc-group-label", item.status === "current" ? "CLI command" : "CLI fix command"));
    cmdBlock.appendChild(el("pre", "lc-text-well is-wrapped lc-mono", cmd));
    cmdBlock.appendChild(makeCopyButton(cmd, "Copy command"));
    detailBody.appendChild(cmdBlock);

    const techFacts = el("dl", "lc-fact-list");
    techFacts.appendChild(el("dt", "", "Desired identity"));
    techFacts.appendChild(el("dd", "lc-mono", item.desiredIdentity || "-"));
    techFacts.appendChild(el("dt", "", "Observed identity"));
    techFacts.appendChild(el("dd", "lc-mono", item.observedIdentity || "-"));
    if (Array.isArray(item.dependsOn) && item.dependsOn.length > 0) {
      techFacts.appendChild(el("dt", "", "Depends on"));
      techFacts.appendChild(el("dd", "lc-mono", item.dependsOn.join(", ")));
    }
    detailBody.appendChild(makeDisclosure("Identities & dependencies", techFacts, item.status !== "current"));
  }

  function openDetailDrawer(item, triggerEl) {
    if (!detailDrawer || !detailBackdrop) return;
    activeDrawerTargetName = item.name;
    lastDrawerTrigger = triggerEl || document.activeElement;
    renderDetailDrawerContent(item);
    detailBackdrop.hidden = false;
    detailDrawer.setAttribute("data-open", "true");
    detailDrawer.setAttribute("aria-hidden", "false");
    if (detailCloseBtn) detailCloseBtn.focus();
  }

  function closeDetailDrawer() {
    if (!detailDrawer || !detailBackdrop) return;
    activeDrawerTargetName = null;
    detailBackdrop.hidden = true;
    detailDrawer.setAttribute("data-open", "false");
    detailDrawer.setAttribute("aria-hidden", "true");
    if (lastDrawerTrigger && typeof lastDrawerTrigger.focus === "function") lastDrawerTrigger.focus();
    lastDrawerTrigger = null;
  }

  if (detailCloseBtn) detailCloseBtn.addEventListener("click", closeDetailDrawer);
  if (detailBackdrop) detailBackdrop.addEventListener("click", closeDetailDrawer);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && detailDrawer && detailDrawer.getAttribute("data-open") === "true") {
      ev.preventDefault();
      closeDetailDrawer();
    }
  });
`
