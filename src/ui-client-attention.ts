/**
 * Inline browser script fragment for wotter's Quick Overview strip, taskybara pause banner,
 * and Needs Attention split triage cards (`lc-triage-card`) with `rattorney` task creation.
 */

import { TASK_ICON_SVG } from "./ui-cockpit.js"
import {
  formatAttentionReason,
  remediationGuideForTarget,
  type RemediationGuide,
  type RemediationGuideInput,
} from "./ui-remediation.js"

export { formatAttentionReason, remediationGuideForTarget, type RemediationGuide, type RemediationGuideInput }

/** Browser script fragment for overview strip, taskybara pause banner, and Needs Attention triage cards. */
export const CLIENT_ATTENTION_SCRIPT = `
  const TASK_SVG = ${JSON.stringify(TASK_ICON_SVG)};
  const createdTasksByTarget = new Map();
  let toastHideTimer = null;

  function showToast(message, isError) {
    const toastEl = document.getElementById("wot-toast");
    if (!toastEl) return;
    toastEl.textContent = message;
    if (isError) toastEl.setAttribute("data-tone", "bad");
    else toastEl.setAttribute("data-tone", "good");
    toastEl.hidden = false;
    if (toastHideTimer) clearTimeout(toastHideTimer);
    toastHideTimer = setTimeout(() => { toastEl.hidden = true; }, 4500);
  }

  function scrollToElement(node) {
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function buildReverseDepsMap(targets) {
    const rev = new Map();
    for (const t of targets) {
      if (!Array.isArray(t.dependsOn)) continue;
      for (const dep of t.dependsOn) {
        let list = rev.get(dep);
        if (!list) { list = []; rev.set(dep, list); }
        list.push(t.name);
      }
    }
    for (const list of rev.values()) list.sort();
    return rev;
  }

  ${remediationGuideForTarget.toString()}
  const remediationGuide = remediationGuideForTarget;
  ${formatAttentionReason.toString()}

  function renderTaskybaraPause(tp, taskybaraRegistered) {
    if (!pauseEl || !tp) return;
    pauseEl.replaceChildren();
    pauseEl.className = "lc-batch-gate";
    pauseEl.setAttribute("data-state", tp.state);
    if (tp.state === "running" && taskybaraRegistered === false) {
      pauseEl.removeAttribute("data-tone");
      pauseEl.hidden = true;
      return;
    }
    pauseEl.hidden = false;
    if (tp.state === "running") {
      pauseEl.removeAttribute("data-tone");
      const dot = el("span", "lc-dot");
      dot.setAttribute("data-tone", "good");
      dot.setAttribute("aria-hidden", "true");
      const compact = el("span", "lc-batch-gate-compact");
      compact.append(el("span", "lc-batch-gate-kicker", "taskybara"), el("span", "lc-batch-gate-state", "Batch active"));
      pauseEl.append(dot, compact);
      return;
    }
    const tone = tp.state === "paused" ? "warn" : "bad";
    pauseEl.setAttribute("data-tone", tone);
    const head = el("header", "lc-batch-gate-head");
    const h2 = el("h2", "");
    const dot = el("span", "lc-dot");
    dot.setAttribute("data-tone", tone);
    dot.setAttribute("aria-hidden", "true");
    h2.append(dot, el("span", "", "taskybara batch pause"));
    head.append(h2, el("span", "lc-batch-gate-badge", tp.state === "paused" ? "Paused" : "registry read error"));
    const body = el("div", "lc-batch-gate-body");
    if (tp.state === "paused") {
      const list = el("dl", "lc-fact-list");
      for (const [label, value, mono] of [["Reason", tp.reason, false], ["Since", tp.since, true], ["By", tp.by, true]]) {
        list.appendChild(el("dt", "", label));
        list.appendChild(el("dd", mono ? "lc-mono" : "", value));
      }
      body.append(list, makeDisclosure("Registry path", el("span", "lc-mono", tp.registryPath), false));
    } else {
      body.append(
        el("p", "lc-small-print lc-batch-gate-detail", "Could not read tools registry: " + tp.error),
        makeDisclosure("Registry path", el("span", "lc-mono", tp.registryPath), false),
      );
    }
    pauseEl.append(head, body);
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

    function addCell(iconKey, value, label, tone, onClick) {
      const btn = el("button", "lc-glance-item");
      btn.type = "button";
      if (tone) btn.setAttribute("data-tone", tone);
      const ico = el("span", "lc-glance-icon");
      ico.setAttribute("aria-hidden", "true");
      ico.insertAdjacentHTML("beforeend", STRUCT_ICO[iconKey] || STRUCT_ICO.inventory);
      const copy = el("span", "lc-glance-copy");
      copy.append(el("span", "lc-glance-val", value), el("span", "lc-glance-lbl", label));
      const cue = el("span", "lc-glance-cue");
      cue.setAttribute("aria-hidden", "true");
      cue.insertAdjacentHTML("beforeend", CHEV_SVG);
      btn.append(ico, copy, cue);
      btn.addEventListener("click", onClick);
      overviewStripEl.appendChild(btn);
    }

    addCell(
      "attention",
      String(attention.length),
      attention.length === 1 ? "Needs attention" : "Need attention",
      failed > 0 ? "bad" : attention.length > 0 ? "warn" : "good",
      () => scrollToElement(attention.length > 0 ? attentionSectionEl : cockpitEl),
    );
    addCell("healthy", healthy + "/" + targets.length, "Healthy", "good", () => scrollToElement(inventorySectionEl));
    if (localUis.length > 0) {
      const localOk = localUis.filter((t) => t.status === "current").length;
      addCell("launchers", localOk + "/" + localUis.length, "Local UIs", groupTone(localUis) || "secondary", () => scrollToElement(cockpitEl));
    }
    if (onlineUis.length > 0) {
      const onlineOk = onlineUis.filter((t) => t.status === "current").length;
      addCell("online", onlineOk + "/" + onlineUis.length, "Remote & Online", groupTone(onlineUis) || "secondary", () => {
        boardManuallyToggled = true;
        boardOpenState = true;
        renderLauncher(targets);
        const fold = cockpitEl ? cockpitEl.querySelector(".wot-board-fold") : null;
        scrollToElement(fold || cockpitEl);
      });
    }
    if (serviceGroup.length > 0) {
      const svcOk = serviceGroup.filter((t) => t.status === "current").length;
      addCell("services", svcOk + "/" + serviceGroup.length, "Services & MCP", groupTone(serviceGroup), () => {
        openInventoryKinds.add("service");
        openInventoryKinds.add("mcp-server");
        renderHealthyInventory(targets);
        scrollToElement(inventorySectionEl);
      });
    }
    if (buildGroup.length > 0) {
      const bldOk = buildGroup.filter((t) => t.status === "current").length;
      addCell("builds", bldOk + "/" + buildGroup.length, "Builds & Decks", groupTone(buildGroup), () => {
        openInventoryKinds.add("package-build");
        openInventoryKinds.add("npm-package");
        openInventoryKinds.add("skills-rizzplay");
        openInventoryKinds.add("ide-plugin-slot");
        renderHealthyInventory(targets);
        scrollToElement(inventorySectionEl);
      });
    }
  }

  function statusLabel(status) {
    const s = String(status || "unknown");
    return s.length > 0 ? s.charAt(0).toUpperCase() + s.slice(1) : "Unknown";
  }

  function makeCreatedTaskControl(task) {
    const shortId = task.shortId || task.id || "task";
    if (typeof task.uiUrl === "string" && task.uiUrl.length > 0) {
      const link = el("a", "lc-button");
      link.href = decorateCockpitUrl(task.uiUrl, true);
      applyPaneLinkAttrs(link, "Open task " + shortId + " in rattorney");
      link.appendChild(el("span", "", "Task " + shortId));
      link.insertAdjacentHTML("beforeend", OPEN_SVG);
      return link;
    }
    const doneBtn = el("button", "lc-button");
    doneBtn.type = "button";
    doneBtn.disabled = true;
    doneBtn.textContent = "Created " + shortId;
    return doneBtn;
  }

  function makeCreateTaskControl(item) {
    const existing = createdTasksByTarget.get(item.name);
    if (existing) return makeCreatedTaskControl(existing);

    const btn = el("button", "lc-button lc-button-accent");
    btn.type = "button";
    btn.title = "Create a rattorney task to investigate, fix, and check whether a double-loop fix is recommended";
    btn.insertAdjacentHTML("beforeend", TASK_SVG);
    const labelSpan = el("span", "", "Create task");
    btn.appendChild(labelSpan);
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      labelSpan.textContent = "Creating…";
      try {
        const res = await fetch("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetName: item.name }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok || !payload.task) {
          throw new Error(payload.error || "HTTP " + res.status);
        }
        createdTasksByTarget.set(item.name, payload.task);
        const replacement = makeCreatedTaskControl(payload.task);
        btn.replaceWith(replacement);
        const shortId = payload.task.shortId || payload.task.id;
        showToast("Created rattorney task " + shortId + (payload.task.project ? " (" + payload.task.project + ")" : ""), false);
      } catch (err) {
        btn.disabled = false;
        labelSpan.textContent = "Create task";
        showToast("Could not create task: " + (err && err.message ? err.message : String(err)), true);
      }
    });
    return btn;
  }

  function renderAttentionSection(targets) {
    if (!attentionSectionEl) return;
    const attention = sortAttention(targets.filter((t) => t.status !== "current"));
    attentionSectionEl.replaceChildren();
    if (cockpitGridEl) cockpitGridEl.setAttribute("data-has-attention", attention.length > 0 ? "true" : "false");
    if (attention.length === 0) {
      attentionSectionEl.hidden = true;
      attentionSectionEl.removeAttribute("data-tone");
      return;
    }
    attentionSectionEl.hidden = false;
    const hasFailed = attention.some((t) => t.status === "failed");
    const zoneTone = hasFailed ? "bad" : "warn";
    attentionSectionEl.className = "lc-zone is-compact wot-attention-section";
    attentionSectionEl.setAttribute("data-tone", zoneTone);

    const tally = el("span", "lc-tally");
    for (const [statusKey, tone] of [["failed", "bad"], ["outdated", "warn"], ["stale", "warn"], ["deferred", "open"], ["unknown", "other"]]) {
      const n = attention.filter((t) => t.status === statusKey).length;
      if (n > 0) {
        const bit = el("span", "", n + " " + statusKey);
        bit.setAttribute("data-tone", tone);
        tally.appendChild(bit);
      }
    }
    attentionSectionEl.appendChild(makeZoneHead({
      icon: "attention",
      title: "Needs Attention",
      count: attention.length,
      countTone: zoneTone,
      extraLead: [tally],
      caption: "Drift · 1-click task",
    }));

    const zoneBody = el("div", "lc-zone-body");
    const stack = el("div", "wot-attn-stack");
    const visibleItems = showAllAttention ? attention : attention.slice(0, 3);
    for (const item of visibleItems) {
      const tone = statusTone(item.status);
      const blocks = lastReverseDeps.get(item.name) || [];

      const card = el("article", "lc-triage-card lc-attn-primary wot-attn-card");
      card.setAttribute("data-tone", tone);
      const body = el("div", "lc-triage-body");

      const title = el("h3", "lc-triage-title");
      const rowMark = makeRowBrandMark(item, 24);
      if (rowMark) title.appendChild(rowMark);
      title.appendChild(el("span", "", item.name));
      body.appendChild(title);

      if (typeof item.reason === "string" && item.reason.trim().length > 0) {
        const cleanReason = formatAttentionReason(item.reason, remediationCommand(item)) || item.reason.trim();
        body.appendChild(el("p", "lc-triage-observed", cleanReason));
      }

      const stub = el("aside", "lc-triage-stub");
      stub.setAttribute("aria-label", "Classification and actions for " + item.name);
      const topNotch = el("span", "lc-stub-notch top");
      topNotch.setAttribute("aria-hidden", "true");
      const botNotch = el("span", "lc-stub-notch bot");
      botNotch.setAttribute("aria-hidden", "true");

      const stubTop = el("div", "lc-triage-stub-top");
      const statusCap = el("div", "lc-triage-status");
      statusCap.setAttribute("data-tone", tone);
      const dot = el("i", "lc-dot");
      dot.setAttribute("data-tone", tone);
      dot.setAttribute("aria-hidden", "true");
      statusCap.append(dot, el("span", "", statusLabel(item.status)));
      stubTop.appendChild(statusCap);

      const meta = el("dl", "lc-triage-meta");
      const kindField = el("div", "lc-triage-field");
      kindField.append(el("dt", "", "Kind"), el("dd", "", KIND_LABEL[item.kind] || item.kind));
      meta.appendChild(kindField);

      if (blocks.length > 0) {
        const blocksField = el("div", "lc-triage-field");
        blocksField.setAttribute("data-tone", "warn");
        blocksField.title = "Downstream dependents: " + blocks.join(", ");
        blocksField.append(
          el("dt", "", "Blocks"),
          el("dd", "", blocks.length <= 2 ? blocks.join(", ") : blocks[0] + " +" + (blocks.length - 1) + " more"),
        );
        meta.appendChild(blocksField);
      }
      stubTop.appendChild(meta);

      const actions = el("div", "lc-triage-actions");
      actions.appendChild(makeCreateTaskControl(item));

      const hasUi = typeof item.uiUrl === "string" && item.uiUrl.length > 0;
      const actionsSec = el("div", "lc-triage-actions-sec");
      if (hasUi) {
        const openLink = el("a", "lc-button lc-button-small");
        openLink.href = decorateCockpitUrl(item.uiUrl);
        applyPaneLinkAttrs(openLink, item.uiLabel || item.name);
        openLink.appendChild(el("span", "", "Open UI"));
        openLink.insertAdjacentHTML("beforeend", OPEN_SVG);
        actionsSec.appendChild(openLink);
      }
      const mapBtn = el("button", "lc-button lc-button-small", "Map");
      mapBtn.type = "button";
      mapBtn.title = "Focus " + item.name + " on the System Map";
      mapBtn.addEventListener("click", () => {
        if (typeof openSystemMapForTarget === "function") openSystemMapForTarget(item);
      });
      actionsSec.appendChild(mapBtn);
      const inspectBtn = el("button", "lc-button lc-button-small", "Details");
      inspectBtn.type = "button";
      inspectBtn.addEventListener("click", () => openDetailDrawer(item, inspectBtn));
      actionsSec.appendChild(inspectBtn);
      actions.appendChild(actionsSec);

      stub.append(topNotch, stubTop, actions, botNotch);
      card.append(body, stub);
      stack.appendChild(card);
    }
    zoneBody.appendChild(stack);
    if (attention.length > 3) {
      const moreBar = el("div", "wot-attn-more");
      const hiddenCount = attention.length - 3;
      const moreBtn = el("button", "lc-text-button", showAllAttention ? "Show top 3" : "Show +" + hiddenCount + " more needing attention");
      moreBtn.type = "button";
      moreBtn.addEventListener("click", () => {
        showAllAttention = !showAllAttention;
        renderAttentionSection(targets);
      });
      moreBar.appendChild(moreBtn);
      zoneBody.appendChild(moreBar);
    }
    attentionSectionEl.appendChild(zoneBody);
  }
`
