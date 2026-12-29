/**
 * Inline browser script for the dynamic live-probed `Cockpits` top-bar switcher
 * and `Ctrl+K` quick-jump palette in the wotter Service Cockpit UI.
 *
 * Expects `el` and `displayAddress` helpers in enclosing IIFE scope.
 */
export const COCKPIT_SWITCHER_SCRIPT = `
  const cockpitsMenuBtn = document.getElementById("cockpits-menu-btn");
  const cockpitsCountEl = document.getElementById("cockpits-count");
  const cockpitsPopoverEl = document.getElementById("cockpits-popover");
  const cockpitLinksEl = document.getElementById("cockpit-links");
  const cockpitsPaletteBtn = document.getElementById("cockpits-palette-trigger");
  const cockpitsDialogEl = document.getElementById("cockpits-palette");
  const cockpitsSearchEl = document.getElementById("cockpits-palette-search");
  const cockpitsPaletteListEl = document.getElementById("cockpits-palette-list");
  const cockpitsPaletteEmptyEl = document.getElementById("cockpits-palette-empty");
  const cockpitsPaletteCloseBtn = document.getElementById("cockpits-palette-close");

  let availableCockpits = [];
  let filteredCockpits = [];
  let selectedCockpitIdx = 0;
  let previousFocus = null;

  function safeHttpHref(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || "").trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      const normalized = parsed.href.replace(/\\/+$/, "") + "/";
      return typeof decorateCockpitUrl === "function" ? decorateCockpitUrl(normalized, true) : normalized;
    } catch {
      return null;
    }
  }

  function buildCockpitRow(item, active) {
    const href = safeHttpHref(item.url);
    if (!href) return null;
    const label = item.label || item.tool;
    const link = el("a", active ? "lc-row cockpit-switch-row is-current" : "lc-row cockpit-switch-row");
    link.href = href;
    link.setAttribute("data-cockpit-link", "1");
    if (active) link.setAttribute("aria-current", "true");
    const main = el("span", "lc-row-main");
    const brand = typeof resolveBrandSpec === "function" ? resolveBrandSpec(item.tool, item.label) : null;
    if (brand && brand.kind === "lockup" && brand.slug) {
      const brandWrap = el("span", "lc-brand-switcher-row-brand");
      const lockup = el("span", "lc-brand-lockup");
      const darkImg = document.createElement("img");
      darkImg.className = "lc-brand-lockup-img is-dark";
      darkImg.src = "/assets/brands/lockup-" + brand.slug + "-dark.svg";
      darkImg.alt = label;
      darkImg.height = 24;
      const lightImg = document.createElement("img");
      lightImg.className = "lc-brand-lockup-img is-light";
      lightImg.src = "/assets/brands/lockup-" + brand.slug + "-light.svg";
      lightImg.alt = label;
      lightImg.height = 24;
      let fellBack = false;
      const fallbackToText = () => {
        if (fellBack) return;
        fellBack = true;
        brandWrap.replaceWith(el("span", "lc-row-name", label));
      };
      darkImg.addEventListener("error", fallbackToText);
      lightImg.addEventListener("error", fallbackToText);
      lockup.append(darkImg, lightImg);
      brandWrap.appendChild(lockup);
      main.appendChild(brandWrap);
    } else {
      main.appendChild(el("span", "lc-row-name", label));
    }
    main.appendChild(el("span", "lc-row-detail", displayAddress(item.url)));
    const dot = el("span", "lc-dot");
    dot.setAttribute("data-tone", "good");
    dot.setAttribute("aria-hidden", "true");
    link.append(main, dot);
    return link;
  }

  function closeCockpitsPopover() {
    if (!cockpitsPopoverEl || !cockpitsMenuBtn) return;
    cockpitsPopoverEl.hidden = true;
    cockpitsMenuBtn.setAttribute("aria-expanded", "false");
  }

  function closeCockpitsPalette() {
    if (cockpitsDialogEl && cockpitsDialogEl.open) cockpitsDialogEl.close();
    if (previousFocus && typeof previousFocus.focus === "function") {
      previousFocus.focus();
      previousFocus = null;
    }
  }

  function renderCockpitsPopover() {
    if (!cockpitLinksEl || !cockpitsMenuBtn || !cockpitsCountEl) return;
    cockpitLinksEl.replaceChildren();
    const hasSiblings = availableCockpits.length > 0;
    cockpitsMenuBtn.disabled = !hasSiblings;
    if (hasSiblings) {
      cockpitsMenuBtn.title = "Switch live Cmoniq cockpit (Ctrl+K)";
      cockpitsMenuBtn.setAttribute("aria-label", "wotter — switch live Cmoniq cockpit");
    } else {
      cockpitsMenuBtn.removeAttribute("title");
      cockpitsMenuBtn.removeAttribute("aria-label");
    }
    cockpitsCountEl.textContent = String(availableCockpits.length);
    cockpitsCountEl.hidden = !hasSiblings;
    if (!hasSiblings) {
      closeCockpitsPopover();
      return;
    }
    for (const item of availableCockpits) {
      const row = buildCockpitRow(item, false);
      if (row) cockpitLinksEl.appendChild(row);
    }
  }

  function renderCockpitsPalette() {
    if (!cockpitsSearchEl || !cockpitsPaletteListEl || !cockpitsPaletteEmptyEl) return;
    const q = cockpitsSearchEl.value.trim().toLowerCase();
    filteredCockpits = q
      ? availableCockpits.filter((item) =>
          String(item.label || "").toLowerCase().includes(q) ||
          String(item.tool || "").toLowerCase().includes(q) ||
          String(item.url || "").toLowerCase().includes(q),
        )
      : availableCockpits.slice();
    if (selectedCockpitIdx >= filteredCockpits.length) {
      selectedCockpitIdx = Math.max(0, filteredCockpits.length - 1);
    }
    cockpitsPaletteListEl.replaceChildren();
    cockpitsPaletteEmptyEl.hidden = filteredCockpits.length > 0;
    if (filteredCockpits.length === 0) {
      cockpitsPaletteEmptyEl.textContent =
        availableCockpits.length === 0
          ? "No other live Cmoniq UIs detected right now."
          : 'No live cockpit matches "' + cockpitsSearchEl.value.trim() + '".';
      return;
    }
    filteredCockpits.forEach((item, idx) => {
      const row = buildCockpitRow(item, idx === selectedCockpitIdx);
      if (row) cockpitsPaletteListEl.appendChild(row);
    });
  }

  async function refreshAvailableCockpits(force) {
    try {
      const res = await fetch(force ? "/api/cockpits?refresh=1" : "/api/cockpits", { cache: "no-store" });
      if (!res.ok) return;
      const payload = await res.json();
      availableCockpits = Array.isArray(payload.available) ? payload.available : [];
      renderCockpitsPopover();
      if (cockpitsDialogEl && cockpitsDialogEl.open) renderCockpitsPalette();
    } catch {
      // Fail open on transient probe errors.
    }
  }

  function openCockpitsPalette() {
    if (!cockpitsDialogEl || !cockpitsSearchEl) return;
    closeCockpitsPopover();
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cockpitsSearchEl.value = "";
    selectedCockpitIdx = 0;
    renderCockpitsPalette();
    if (!cockpitsDialogEl.open) cockpitsDialogEl.showModal();
    cockpitsSearchEl.focus();
    void refreshAvailableCockpits(true);
  }

  cockpitsMenuBtn?.addEventListener("click", (evt) => {
    if (cockpitsMenuBtn.disabled) return;
    evt.stopPropagation();
    const opening = cockpitsPopoverEl.hidden;
    cockpitsPopoverEl.hidden = !opening;
    cockpitsMenuBtn.setAttribute("aria-expanded", opening ? "true" : "false");
    if (opening) void refreshAvailableCockpits(true);
  });
  cockpitsPaletteBtn?.addEventListener("click", openCockpitsPalette);
  cockpitsPaletteCloseBtn?.addEventListener("click", closeCockpitsPalette);
  cockpitsDialogEl?.addEventListener("cancel", (evt) => {
    evt.preventDefault();
    closeCockpitsPalette();
  });
  cockpitsDialogEl?.addEventListener("click", (evt) => {
    if (evt.target === cockpitsDialogEl) closeCockpitsPalette();
  });
  cockpitsSearchEl?.addEventListener("input", () => {
    selectedCockpitIdx = 0;
    renderCockpitsPalette();
  });
  cockpitsSearchEl?.addEventListener("keydown", (evt) => {
    if (evt.key === "ArrowDown") {
      evt.preventDefault();
      if (filteredCockpits.length > 0) {
        selectedCockpitIdx = (selectedCockpitIdx + 1) % filteredCockpits.length;
        renderCockpitsPalette();
      }
    } else if (evt.key === "ArrowUp") {
      evt.preventDefault();
      if (filteredCockpits.length > 0) {
        selectedCockpitIdx = (selectedCockpitIdx - 1 + filteredCockpits.length) % filteredCockpits.length;
        renderCockpitsPalette();
      }
    } else if (evt.key === "Enter") {
      const chosen = filteredCockpits[selectedCockpitIdx];
      const href = chosen ? safeHttpHref(chosen.url) : null;
      if (href) {
        evt.preventDefault();
        window.location.assign(href);
      }
    }
  });
  document.addEventListener("click", (evt) => {
    if (cockpitsPopoverEl && !cockpitsPopoverEl.hidden && !cockpitsPopoverEl.contains(evt.target)) {
      closeCockpitsPopover();
    }
  });
  window.addEventListener("keydown", (evt) => {
    if ((evt.ctrlKey || evt.metaKey) && !evt.altKey && evt.key.toLowerCase() === "k") {
      evt.preventDefault();
      if (cockpitsDialogEl && cockpitsDialogEl.open) closeCockpitsPalette();
      else openCockpitsPalette();
      return;
    }
    if (!evt.ctrlKey && !evt.metaKey && !evt.altKey && evt.key === "/" && !isEditableTarget(evt.target) && !(cockpitsDialogEl && cockpitsDialogEl.open)) {
      evt.preventDefault();
      openCockpitsPalette();
      return;
    }
    if (evt.key === "Escape" && cockpitsPopoverEl && !cockpitsPopoverEl.hidden) {
      evt.preventDefault();
      closeCockpitsPopover();
      cockpitsMenuBtn?.focus();
    }
  });
  window.addEventListener("focus", () => void refreshAvailableCockpits(true));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refreshAvailableCockpits(true);
  });
`
