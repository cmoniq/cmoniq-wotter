/**
 * Server-side remediation guidance helper + inline browser script fragment for wotter's
 * Quick Overview strip, taskybara pause banner, and Needs Attention perforated decision cards.
 */

export interface RemediationGuideInput {
  readonly name: string
  readonly kind: string
  readonly status?: string
  readonly reason?: string
  readonly uiUrl?: string
}

export interface RemediationGuide {
  readonly heading: string
  readonly instruction: string
}

/** Produce concrete, plain-language operator directions for a non-current wotter target. */
export function remediationGuideForTarget(
  target: RemediationGuideInput,
  blocks: readonly string[] = [],
): RemediationGuide {
  const reason = String(target.reason ?? "")
  const status = String(target.status ?? "unknown")
  const list = Array.isArray(blocks) ? blocks : []
  const blocksPreview =
    list.length <= 2 ? list.join(", ") : `${list[0]}, ${list[1]} (+${list.length - 2} more)`

  if (target.name === "worktrees-attention") {
    return {
      heading: "Clean up open worktrees",
      instruction:
        "Run the command below in a terminal to review and remove cleanable agent worktrees. For dirty ones, inspect the listed worktree first to commit or discard unfinished edits.",
    }
  }
  if (target.kind === "mcp-server") {
    const ideMatch = /\(([a-zA-Z0-9._-]{2,})\)(?!.*\([a-zA-Z0-9._-]{2,}\))/.exec(reason)
    const ideHint = ideMatch?.[1] ? ` (${ideMatch[1]})` : ""
    return {
      heading: "Reload stale MCP server",
      instruction: `An IDE session${ideHint} is still running an older MCP server process from before the latest build. Run the command below — or reload that IDE window — so tools pick up the current build.`,
    }
  }
  if (target.kind === "package-build") {
    if (list.length > 0) {
      return {
        heading: "Rebuild outdated package",
        instruction: `Source files changed since the last build, blocking ${list.length} downstream target${list.length === 1 ? "" : "s"} (${blocksPreview}). Run the command below in a terminal to rebuild this package first, then update any remaining affected services.`,
      }
    }
    return {
      heading: "Rebuild outdated package",
      instruction:
        "Source files changed since the last build. Run the command below in a terminal to rebuild this package and refresh its build identity.",
    }
  }
  if (target.kind === "service") {
    if (status === "deferred") {
      return {
        heading: "Wait for active session to finish",
        instruction:
          "Refresh is deferred because an active session is using this service. Wait until it goes idle, or run the command below once ready.",
      }
    }
    return {
      heading: "Restart or update service",
      instruction:
        "This service is stopped or running behind the latest build. Run the command below in a terminal to rebuild prerequisites and restart the unit cleanly.",
    }
  }
  if (target.kind === "ide-plugin-slot" || target.kind === "skills-rizzplay") {
    return {
      heading: "Re-sync compiled slot or skill deck",
      instruction:
        "Compiled skills or IDE plugin files differ from repository sources. Run the command below in a terminal to recompile and sync them.",
    }
  }
  if (target.kind === "npm-package") {
    return {
      heading: "Update installed CLI",
      instruction:
        "The globally installed CLI differs from the expected version. Run the command below in a terminal to update it.",
    }
  }
  if (target.kind === "health-check") {
    if (/\brun:\s*\S+/.test(reason)) {
      return {
        heading: "Run suggested cleanup",
        instruction:
          "This health check reported an actionable issue with a suggested command. Run the command below in a terminal, or click Inspect details to see full diagnostics.",
      }
    }
    if (target.uiUrl) {
      return {
        heading: "Inspect failing endpoint",
        instruction:
          "The live HTTP health check failed. Open the UI to check the service directly, or run the command below in a terminal for probe diagnostics.",
      }
    }
    return {
      heading: "Inspect failing health check",
      instruction:
        "This workstation health check failed. Run the command below in a terminal to view the full diagnostic output.",
    }
  }
  return {
    heading: "Inspect target status",
    instruction:
      "Status could not be verified automatically. Click Inspect details to review identities and dependencies, or run the command below in a terminal.",
  }
}

/** Browser script fragment for overview strip, taskybara pause banner, and Needs Attention decision cards. */
export const CLIENT_ATTENTION_SCRIPT = `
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

    const uniqueCmds = [];
    for (const item of attention) {
      const c = remediationCommand(item);
      if (!uniqueCmds.includes(c)) uniqueCmds.push(c);
    }

    const head = el("header", "wot-attn-head");
    const headingWrap = el("div", "lc-section-head");
    headingWrap.appendChild(el("h2", "", "Needs Attention"));
    const count = el("span", "lc-count", String(attention.length));
    count.setAttribute("data-tone", hasFailed ? "bad" : "warn");
    headingWrap.appendChild(count);

    const tally = el("span", "lc-tally");
    for (const [statusKey, tone] of [["failed", "bad"], ["outdated", "warn"], ["stale", "warn"], ["deferred", "open"], ["unknown", "other"]]) {
      const n = attention.filter((t) => t.status === statusKey).length;
      if (n > 0) {
        const bit = el("span", "", n + " " + statusKey);
        bit.setAttribute("data-tone", tone);
        tally.appendChild(bit);
      }
    }
    headingWrap.appendChild(tally);
    head.appendChild(headingWrap);

    const headRight = el("div", "wot-head-inline");
    headRight.appendChild(el("span", "lc-small-print", "Read-only · run copied commands in a terminal"));
    if (attention.length >= 2) {
      headRight.appendChild(makeCopyButton(uniqueCmds.join(" && "), "Copy all fixes", true));
    }
    head.appendChild(headRight);
    attentionSectionEl.appendChild(head);

    const stack = el("div", "wot-attn-stack");
    for (const item of attention) {
      const tone = statusTone(item.status);
      const blocks = lastReverseDeps.get(item.name) || [];
      const guide = remediationGuide(item, blocks);
      const cmd = remediationCommand(item);

      const card = el("article", "lc-decision-card lc-attn-primary wot-attn-card");
      const main = el("div", "lc-decision-main");

      const meta = el("div", "wot-attn-meta");
      meta.appendChild(makeTag(tone, item.status));
      meta.appendChild(el("span", "lc-kind-badge is-quiet", KIND_LABEL[item.kind] || item.kind));
      if (blocks.length > 0) {
        const chip = el("span", "lc-meta-chip");
        chip.setAttribute("data-tone", "warn");
        chip.title = "Downstream dependents: " + blocks.join(", ");
        chip.appendChild(el("strong", "", "Blocks"));
        chip.appendChild(el("span", "", blocks.length <= 2 ? blocks.join(", ") : blocks[0] + " +" + (blocks.length - 1) + " more"));
        meta.appendChild(chip);
      }
      main.appendChild(meta);

      const titleRow = el("div", "wot-attn-title");
      const rowMark = makeRowBrandMark(item, 24);
      if (rowMark) titleRow.appendChild(rowMark);
      titleRow.appendChild(el("h3", "lc-mono", item.name));
      main.appendChild(titleRow);

      if (item.reason) {
        const reasonRow = el("p", "wot-attn-reason");
        reasonRow.appendChild(el("span", "lc-decision-eyebrow", "Observed"));
        reasonRow.appendChild(el("span", "", item.reason));
        main.appendChild(reasonRow);
      }

      const guideBox = el("div", "lc-explain-box wot-attn-guide " + (tone === "bad" ? "bad" : tone === "open" ? "open" : "warn"));
      const guideText = el("p", "");
      guideText.appendChild(el("strong", "lc-explain-label", "What to do — " + guide.heading + ":"));
      guideText.appendChild(document.createTextNode(" " + guide.instruction));
      guideBox.appendChild(guideText);
      guideBox.appendChild(el("code", "lc-text-well is-inline lc-mono wot-fix-cmd", cmd));
      main.appendChild(guideBox);

      const answers = el("div", "lc-decision-answers");
      answers.appendChild(el("span", "lc-decision-eyebrow", "Action"));
      answers.appendChild(makeCopyButton(cmd, "Copy fix", false));
      if (typeof item.uiUrl === "string" && item.uiUrl.length > 0) {
        answers.appendChild(makeOpenLink(item.uiUrl, item.uiLabel || item.name, "Open UI"));
      }
      const inspectBtn = el("button", "lc-text-button", "Inspect details");
      inspectBtn.type = "button";
      inspectBtn.addEventListener("click", () => openDetailDrawer(item, inspectBtn));
      answers.appendChild(inspectBtn);

      card.append(main, answers);
      stack.appendChild(card);
    }
    attentionSectionEl.appendChild(stack);
  }
`
