/**
 * Crisp 16x16 Ligne Claire structural icons and shared `lc-zone` header helper
 * for wotter's operator cockpit (strictly `currentColor`, zero raw colour literals).
 */

export const ATTENTION_ICON_SVG =
  '<svg class="lc-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 14 13H2L8 2.2Z"/><path d="M8 6.3v3.1"/><circle cx="8" cy="11.2" r="0.6" fill="currentColor" stroke="none"/></svg>'

export const HEALTHY_ICON_SVG =
  '<svg class="lc-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><path d="M5.6 8.2 7.2 9.8 10.6 6.4"/></svg>'

export const LAUNCHERS_ICON_SVG =
  '<svg class="lc-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1"/><rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1"/><rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1"/><rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1"/></svg>'

export const ONLINE_ICON_SVG =
  '<svg class="lc-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><path d="M2.6 8h10.8M8 2.4a8.2 8.2 0 0 1 0 11.2M8 2.4a8.2 8.2 0 0 0 0 11.2"/></svg>'

export const SERVICES_ICON_SVG =
  '<svg class="lc-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.4" y="2.6" width="11.2" height="4.2" rx="1.1"/><rect x="2.4" y="9.2" width="11.2" height="4.2" rx="1.1"/><circle cx="5" cy="4.7" r="0.6" fill="currentColor" stroke="none"/><circle cx="5" cy="11.3" r="0.6" fill="currentColor" stroke="none"/></svg>'

export const BUILDS_ICON_SVG =
  '<svg class="lc-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2 13.5 5v6L8 14 2.5 11V5L8 2Z"/><path d="M2.5 5 8 8l5.5-3M8 8v6"/></svg>'

export const INVENTORY_ICON_SVG =
  '<svg class="lc-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.4h11M2.5 8h11M2.5 11.6h7.5"/></svg>'

/** Inline browser helper constants and `makeZoneHead` factory for wotter's secondary structure. */
export const CLIENT_STRUCTURE_SCRIPT = `
  const STRUCT_ICO = {
    attention: ${JSON.stringify(ATTENTION_ICON_SVG)},
    healthy: ${JSON.stringify(HEALTHY_ICON_SVG)},
    launchers: ${JSON.stringify(LAUNCHERS_ICON_SVG)},
    online: ${JSON.stringify(ONLINE_ICON_SVG)},
    services: ${JSON.stringify(SERVICES_ICON_SVG)},
    builds: ${JSON.stringify(BUILDS_ICON_SVG)},
    inventory: ${JSON.stringify(INVENTORY_ICON_SVG)},
  };

  function makeZoneHead(opts) {
    const head = el("header", "lc-zone-head");
    const lead = el("div", "lc-zone-lead");
    const mark = el("span", "lc-zone-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.insertAdjacentHTML("beforeend", STRUCT_ICO[opts.icon] || STRUCT_ICO.inventory);
    lead.appendChild(mark);
    const h2 = el("h2", "", opts.title);
    if (opts.headingId) h2.id = opts.headingId;
    lead.appendChild(h2);
    if (opts.count !== undefined && opts.count !== null && opts.count !== "") {
      const count = el("span", "lc-count", String(opts.count));
      if (opts.countTone) count.setAttribute("data-tone", opts.countTone);
      lead.appendChild(count);
    }
    if (opts.extraLead) {
      for (const node of opts.extraLead) lead.appendChild(node);
    }
    if (opts.caption) {
      lead.appendChild(el("span", "lc-zone-caption", opts.caption));
    }
    head.appendChild(lead);
    if (opts.actions && opts.actions.length > 0) {
      const acts = el("div", "lc-zone-actions");
      for (const node of opts.actions) acts.appendChild(node);
      head.appendChild(acts);
    }
    return head;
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
`
