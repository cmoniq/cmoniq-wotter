/**
 * Per-category Healthy Inventory summary helper + inline browser script fragment for wotter's
 * collapsed Healthy Inventory fold-cards and slide-over Target Detail Drawer.
 */

export interface InventorySummaryItem {
  readonly name: string
  readonly kind: string
  readonly status: string
  readonly uiUrl?: string
}

export interface InventoryGroupSummary {
  readonly healthyCount: number
  readonly totalCount: number
  readonly nonCurrentCounts: readonly (readonly [string, number, string])[]
  readonly summaryNote: string
}

/** Build a concise per-category summary for a Healthy Inventory fold-card header (self-contained for browser reuse). */
export function summarizeInventoryGroup(
  kind: string,
  healthyItems: readonly InventorySummaryItem[],
  allKindItems: readonly InventorySummaryItem[],
): InventoryGroupSummary {
  const isLoopback = (item: InventorySummaryItem): boolean => {
    if (!item.uiUrl) return false
    if (item.kind === "service") return true
    try {
      const host = new URL(item.uiUrl).hostname.toLowerCase()
      return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || host.endsWith(".localhost")
    } catch {
      return false
    }
  }
  const nonCurrent = allKindItems.filter((t) => t.status !== "current")
  const nonCurrentCounts: [string, number, string][] = []
  for (const [key, tone] of [
    ["failed", "bad"],
    ["outdated", "warn"],
    ["stale", "warn"],
    ["deferred", "open"],
    ["unknown", "other"],
  ] as const) {
    const n = nonCurrent.filter((t) => t.status === key).length
    if (n > 0) nonCurrentCounts.push([key, n, tone])
  }

  const parts: string[] = []
  if (kind === "service") {
    const uiCount = healthyItems.filter((t) => typeof t.uiUrl === "string" && t.uiUrl.length > 0).length
    const daemonCount = healthyItems.length - uiCount
    if (uiCount > 0) parts.push(`${uiCount} local web UI${uiCount === 1 ? "" : "s"}`)
    if (daemonCount > 0) parts.push(`${daemonCount} background daemon${daemonCount === 1 ? "" : "s"}`)
    parts.push("all active")
  } else if (kind === "mcp-server") {
    const names = healthyItems.map((t) => t.name).slice(0, 4).join(", ")
    const extra = healthyItems.length > 4 ? ` +${healthyItems.length - 4}` : ""
    parts.push(`Active: ${names}${extra}`)
  } else if (kind === "health-check") {
    const onlineUrls = healthyItems.filter((t) => typeof t.uiUrl === "string" && t.uiUrl.length > 0 && !isLoopback(t)).length
    const localChecks = healthyItems.length - onlineUrls
    if (onlineUrls > 0) parts.push(`${onlineUrls} remote & online endpoint${onlineUrls === 1 ? "" : "s"}`)
    if (localChecks > 0) parts.push(`${localChecks} workstation probe${localChecks === 1 ? "" : "s"}`)
    parts.push("healthy")
  } else if (kind === "package-build") {
    parts.push(
      nonCurrent.length === 0
        ? `All ${healthyItems.length} workspace builds match sources`
        : `${healthyItems.length} of ${allKindItems.length} workspace builds match sources`,
    )
  } else if (kind === "ide-plugin-slot") {
    parts.push(`Synced: ${healthyItems.map((t) => t.name.replace(/^slot-/, "")).join(", ")}`)
  } else if (kind === "skills-rizzplay") {
    parts.push(`${healthyItems.length} skill deck${healthyItems.length === 1 ? "" : "s"} compiled & synced`)
  } else {
    const sample = healthyItems.map((t) => t.name).slice(0, 4).join(", ")
    const extra = healthyItems.length > 4 ? ` +${healthyItems.length - 4}` : ""
    parts.push(`Current: ${sample}${extra}`)
  }

  if (nonCurrent.length > 0) {
    const flagged = nonCurrent.map((t) => t.name).slice(0, 2).join(", ")
    const more = nonCurrent.length > 2 ? ` +${nonCurrent.length - 2}` : ""
    parts.push(`attention above: ${flagged}${more}`)
  }

  return {
    healthyCount: healthyItems.length,
    totalCount: allKindItems.length,
    nonCurrentCounts,
    summaryNote: parts.join(" · "),
  }
}

/** Browser script fragment for Healthy Inventory fold-cards and slide-over Target Detail Drawer. */
export const CLIENT_SECTIONS_SCRIPT = `
  ${summarizeInventoryGroup.toString()}
  const summarizeGroup = summarizeInventoryGroup;

  function makeCueKeyItem(tone, iconKey, label) {
    const item = el("span", "lc-cue-item");
    if (tone) {
      item.setAttribute("data-tone", tone);
      const dot = el("span", "lc-dot");
      dot.setAttribute("data-tone", tone);
      dot.setAttribute("aria-hidden", "true");
      item.appendChild(dot);
    } else if (iconKey) {
      item.insertAdjacentHTML("beforeend", STRUCT_ICO[iconKey] || "");
    }
    item.appendChild(el("span", "", label));
    return item;
  }

  function renderHealthyInventory(targets) {
    if (!inventorySectionEl) return;
    const healthy = targets.filter((t) => t.status === "current");
    inventorySectionEl.className = "lc-zone is-quiet is-compact wot-inventory";
    inventorySectionEl.replaceChildren();

    const populated = GROUPS.map(([kind, title]) => {
      const allKind = targets.filter((t) => t.kind === kind);
      const items = healthy.filter((t) => t.kind === kind).sort((a, b) => a.name.localeCompare(b.name));
      return { kind, title, items, allKind, summary: summarizeGroup(kind, items, allKind) };
    }).filter((g) => g.items.length > 0);

    const actions = [];
    if (populated.length > 0) {
      const allOpen = populated.every((g) => openInventoryKinds.has(g.kind));
      const toggleAllBtn = el("button", "lc-text-button", allOpen ? "Collapse all" : "Expand all");
      toggleAllBtn.type = "button";
      toggleAllBtn.addEventListener("click", () => {
        if (allOpen) openInventoryKinds.clear();
        else for (const g of populated) openInventoryKinds.add(g.kind);
        renderHealthyInventory(targets);
      });
      actions.push(toggleAllBtn);
    }
    inventorySectionEl.appendChild(makeZoneHead({
      icon: "inventory",
      title: "Healthy Inventory",
      count: healthy.length + "/" + targets.length,
      countTone: "good",
      caption: populated.length + " groups · Click row for diff",
      actions,
    }));

    const zoneBody = el("div", "lc-zone-body");
    if (populated.length === 0) {
      const empty = el("div", "lc-empty-state");
      empty.insertAdjacentHTML("beforeend", EMPTY_SVG);
      empty.appendChild(el("p", "lc-small-print", targets.length === 0 ? "No managed targets configured." : "All managed targets currently need attention above."));
      zoneBody.appendChild(empty);
      inventorySectionEl.appendChild(zoneBody);
      return;
    }

    const stack = el("div", "wot-inv-stack");
    for (const { kind, title, items, summary } of populated) {
      const fold = el("details", "lc-fold-card lc-attn-quiet lc-inventory-group");
      fold.dataset.kind = kind;
      if (openInventoryKinds.has(kind)) fold.open = true;
      fold.addEventListener("toggle", () => {
        if (fold.open) openInventoryKinds.add(kind);
        else openInventoryKinds.delete(kind);
      });

      const summaryEl = el("summary", "");
      const summaryInner = el("span", "lc-inventory-summary");
      const summaryTop = el("span", "lc-inventory-summary-top");
      summaryTop.appendChild(el("span", "lc-inventory-title", title));
      const tally = el("span", "lc-tally");
      const currentSpan = el("span", "", summary.healthyCount + "/" + summary.totalCount + " current");
      currentSpan.setAttribute("data-tone", "good");
      tally.appendChild(currentSpan);
      for (const [statusKey, count, tone] of summary.nonCurrentCounts) {
        const span = el("span", "", count + " " + statusKey);
        span.setAttribute("data-tone", tone);
        tally.appendChild(span);
      }
      summaryTop.appendChild(tally);
      summaryInner.appendChild(summaryTop);
      summaryInner.appendChild(el("span", "lc-inventory-note", summary.summaryNote));
      summaryEl.appendChild(summaryInner);
      fold.appendChild(summaryEl);

      const body = el("div", "lc-fold-card-body lc-inventory-body");
      const list = el("ul", "lc-row-list");
      const rows = items.map((item) => ({ item, mark: makeRowBrandMark(item, 20) }));
      const hasMarks = rows.some((r) => r.mark !== null);
      for (const { item, mark } of rows) {
        const li = el("li", "");
        const rowBtn = el("button", "lc-row lc-inventory-row");
        rowBtn.type = "button";
        const lead = el("span", "lc-inventory-lead");
        if (mark) lead.appendChild(mark);
        else if (hasMarks) lead.appendChild(el("span", "lc-inventory-mark"));
        const main = el("span", "lc-row-main");
        main.appendChild(el("span", "lc-row-name lc-mono", item.name));
        if (item.reason) main.appendChild(el("span", "lc-row-detail", item.reason));
        lead.appendChild(main);
        rowBtn.appendChild(lead);
        const right = el("span", "lc-inventory-meta");
        if (item.observedIdentity && item.observedIdentity !== "-") {
          const shortId = item.observedIdentity.length > 14 ? item.observedIdentity.slice(0, 12) + "…" : item.observedIdentity;
          right.appendChild(el("span", "lc-inventory-sha", shortId));
        }
        const inspectCue = el("span", "lc-inventory-inspect");
        inspectCue.appendChild(el("span", "", "Details"));
        inspectCue.insertAdjacentHTML("beforeend", CHEV_SVG);
        right.appendChild(inspectCue);
        rowBtn.appendChild(right);
        rowBtn.addEventListener("click", () => openDetailDrawer(item, rowBtn));
        li.appendChild(rowBtn);
        list.appendChild(li);
      }
      body.appendChild(list);
      fold.appendChild(body);
      stack.appendChild(fold);
    }
    zoneBody.appendChild(stack);
    const cueStrip = el("div", "lc-cue-strip wot-cue-footer");
    cueStrip.setAttribute("aria-label", "Cockpit symbol key");
    cueStrip.append(
      makeCueKeyItem("good", "", "Current"),
      makeCueKeyItem("warn", "", "Drift → Create task"),
      makeCueKeyItem("bad", "", "Failed"),
      el("span", "lc-cue-sep"),
      makeCueKeyItem("", "launchers", "Tile → Open UI"),
      makeCueKeyItem("", "inventory", "Row → Build diff"),
    );
    zoneBody.appendChild(cueStrip);
    inventorySectionEl.appendChild(zoneBody);
  }

  function renderDetailDrawerContent(item) {
    if (!detailTitle || !detailBadges || !detailBody) return;
    detailTitle.replaceChildren();
    const drawerMark = makeRowBrandMark(item, 24);
    if (drawerMark) detailTitle.appendChild(drawerMark);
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

    const blocks = lastReverseDeps.get(item.name) || [];
    if (item.status !== "current") {
      const tone = statusTone(item.status);
      const guide = remediationGuide(item, blocks);
      const box = el("div", "lc-explain-box wot-attn-guide " + (tone === "bad" ? "bad" : tone === "open" ? "open" : "warn"));
      const p = el("p", "");
      p.appendChild(el("strong", "lc-explain-label", "What to do — " + guide.heading + ":"));
      p.appendChild(document.createTextNode(" " + guide.instruction));
      box.appendChild(p);
      detailBody.appendChild(box);
    }

    const cmd = remediationCommand(item);
    const cmdBlock = el("div", "wot-drawer-block");
    cmdBlock.appendChild(el("p", "lc-group-label", item.status === "current" ? "CLI command" : "CLI fix command"));
    cmdBlock.appendChild(el("pre", "lc-text-well is-wrapped lc-mono", cmd));
    const drawerActions = el("div", "wot-head-inline");
    drawerActions.appendChild(makeCopyButton(cmd, "Copy command", false));
    const showOnMapBtn = el("button", "lc-button", "Show on Map");
    showOnMapBtn.type = "button";
    showOnMapBtn.setAttribute("data-show-on-map", item.name);
    showOnMapBtn.addEventListener("click", () => {
      if (typeof openSystemMapForTarget === "function") openSystemMapForTarget(item);
    });
    drawerActions.appendChild(showOnMapBtn);
    cmdBlock.appendChild(drawerActions);
    detailBody.appendChild(cmdBlock);

    const desiredVal = item.desiredIdentity || "-";
    const observedVal = item.observedIdentity || "-";
    const inSync = item.status === "current" || desiredVal === observedVal;
    const diffBox = el("div", "lc-identity-diff");
    diffBox.setAttribute("data-match", inSync ? "true" : "false");

    const diffHead = el("div", "lc-identity-head");
    diffHead.appendChild(el("span", "", "Build identity"));
    const verdict = el("span", "lc-identity-verdict");
    verdict.setAttribute("data-tone", inSync ? "good" : "warn");
    const vDot = el("span", "lc-dot");
    vDot.setAttribute("data-tone", inSync ? "good" : "warn");
    vDot.setAttribute("aria-hidden", "true");
    verdict.append(vDot, el("span", "", inSync ? "In sync" : "Drift detected"));
    diffHead.appendChild(verdict);
    diffBox.appendChild(diffHead);

    const idGrid = el("dl", "lc-identity-grid");
    const desiredCell = el("div", "lc-identity-cell");
    desiredCell.append(el("dt", "", "Desired"), el("dd", "", desiredVal));
    const observedCell = el("div", "lc-identity-cell is-observed");
    observedCell.append(el("dt", "", "Observed"), el("dd", "", observedVal));
    idGrid.append(desiredCell, observedCell);
    diffBox.appendChild(idGrid);

    const hasDeps = (item.upstreamUrl && item.upstreamUrl !== item.uiUrl) || (Array.isArray(item.dependsOn) && item.dependsOn.length > 0) || blocks.length > 0;
    if (hasDeps) {
      const deps = el("dl", "lc-identity-deps");
      if (item.upstreamUrl && item.upstreamUrl !== item.uiUrl) {
        const row = el("div", "lc-identity-dep-row");
        row.append(el("dt", "", "Upstream"), el("dd", "", displayAddress(item.upstreamUrl)));
        deps.appendChild(row);
      }
      if (Array.isArray(item.dependsOn) && item.dependsOn.length > 0) {
        const row = el("div", "lc-identity-dep-row");
        row.append(el("dt", "", "Depends on"), el("dd", "", item.dependsOn.join(", ")));
        deps.appendChild(row);
      }
      if (blocks.length > 0) {
        const row = el("div", "lc-identity-dep-row");
        row.setAttribute("data-tone", "warn");
        row.append(el("dt", "", "Blocks"), el("dd", "", blocks.join(", ")));
        deps.appendChild(row);
      }
      diffBox.appendChild(deps);
    }
    detailBody.appendChild(makeDisclosure("Identities & dependencies", diffBox, item.status !== "current"));
  }

  function openDetailDrawer(item, triggerEl) {
    if (!detailDrawer || !detailBackdrop) return;
    activeDrawerTargetName = item.name;
    lastDrawerTrigger = triggerEl || document.activeElement;
    renderDetailDrawerContent(item);
    detailBackdrop.hidden = false;
    detailDrawer.setAttribute("data-open", "true");
    detailDrawer.setAttribute("aria-hidden", "false");
    if (typeof syncTargetHash === "function") syncTargetHash(item.name);
    if (detailCloseBtn) detailCloseBtn.focus();
  }

  function closeDetailDrawer(fromHash) {
    if (!detailDrawer || !detailBackdrop) return;
    activeDrawerTargetName = null;
    detailBackdrop.hidden = true;
    detailDrawer.setAttribute("data-open", "false");
    detailDrawer.setAttribute("aria-hidden", "true");
    if (!fromHash && typeof syncTargetHash === "function") syncTargetHash(null);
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
