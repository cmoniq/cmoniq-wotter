/**
 * Inline browser script fragment binding `@cmoniq/cmoniq-map`'s shared host and modal
 * controllers (`createHostMapController`, `createMapDialogController`) inside wotter's
 * header trigger (`#map-open-btn`) and pop-up modal (`#map-modal-layer`).
 *
 * Lazily mounts the map on first open (or `#map` / `#map-section` deep-link), persists
 * layer/view toggles in `localStorage`, wires cross-cockpit `"Open cockpit"` links from
 * live sibling cockpits and targets, closes cleanly when following `#target=<name>`, and
 * never logs private map names to the browser console.
 */
import { HEALTH_LAYER_ENDPOINT, HEALTH_LAYER_ID, HEALTH_LAYER_NAME } from "./ui-map.js"

/** Browser script fragment wired into `ui-page.ts` inside the enclosing cockpit IIFE. */
export const CLIENT_MAP_SCRIPT = `
  const mapOpenBtnEl = document.getElementById("map-open-btn");
  const mapModalLayerEl = document.getElementById("map-modal-layer");
  const mapModalScrimEl = document.getElementById("map-modal-scrim");
  const mapDialogEl = document.getElementById("map-dialog");
  const mapCloseBtnEl = document.getElementById("map-close-btn");
  const mapRefreshBtnEl = document.getElementById("map-refresh-btn");
  const mapMountEl = document.getElementById("map-mount");
  const mapMetaEl = document.getElementById("map-meta");
  const DEFAULT_HEALTH_LAYER_ID = ${JSON.stringify(HEALTH_LAYER_ID)};
  const DEFAULT_HEALTH_LAYER_NAME = ${JSON.stringify(HEALTH_LAYER_NAME)};
  const DEFAULT_HEALTH_LAYER_ENDPOINT = ${JSON.stringify(HEALTH_LAYER_ENDPOINT)};
  const WOTTER_MAP_STORAGE_KEY = "cmoniq-map:wotter";
  const WOTTER_PART_ALIASES = {
    "quotapus-pro": "quotapus",
    "tracehound-pro": "tracehound",
    "cmoniq-config": "registry",
    "cmon-logging": "logs",
    redactor: "logs",
    opencode: "agents",
  };

  let mapModulePromise = null;
  let mapHostController = null;
  let mapDialogController = null;
  let mapDialogInitPromise = null;
  let suppressMapHashSync = false;

  function loadMapLibrary() {
    if (!mapModulePromise) {
      mapModulePromise = import("/assets/cmoniq-map/index.js");
    }
    return mapModulePromise;
  }

  function normalizeWotterPartId(raw) {
    const clean = String(raw || "").trim().toLowerCase();
    return WOTTER_PART_ALIASES[clean] || clean;
  }

  function inferMapPartFromTarget(item) {
    if (!item || typeof item.name !== "string") return null;
    const raw = item.name.trim();
    if (!raw) return null;
    if (item.kind === "ide-plugin-slot") return "ide-adapter";
    if (item.kind === "package-build" && raw.startsWith("pkg-")) return normalizeWotterPartId(raw.slice(4));
    if (item.kind === "npm-package" && raw.startsWith("npm-")) return normalizeWotterPartId(raw.slice(4));
    if (item.kind === "mcp-server" && raw.startsWith("mcp-")) return normalizeWotterPartId(raw.slice(4));
    if (item.kind === "skills-rizzplay") {
      if (raw.startsWith("skills-")) return normalizeWotterPartId(raw.slice(7));
      if (raw.startsWith("deck-")) return normalizeWotterPartId(raw.slice(5));
    }
    if (item.kind === "service") {
      const stripped = raw.replace(/^svc-/, "").replace(/-(?:ui|tunnel)$/, "");
      return normalizeWotterPartId(stripped);
    }
    if (item.kind === "health-check" && raw.startsWith("health-")) return normalizeWotterPartId(raw.slice(7));
    return normalizeWotterPartId(raw);
  }

  function resolveWotterPartCockpitLink(part) {
    if (!part || typeof part.id !== "string") return null;
    const targetId = normalizeWotterPartId(part.id);
    if (targetId === "wotter") return null;
    if (Array.isArray(availableCockpits)) {
      const sibling = availableCockpits.find((c) => normalizeWotterPartId(c.tool) === targetId && typeof c.url === "string" && c.url.length > 0);
      if (sibling) {
        const href = typeof decorateCockpitUrl === "function" ? decorateCockpitUrl(sibling.url, true) : sibling.url;
        return { href, label: "Open " + (sibling.label || sibling.tool) + " cockpit" };
      }
    }
    const targets = lastPayload && Array.isArray(lastPayload.targets) ? lastPayload.targets : [];
    const matched = targets.find((t) => typeof t.uiUrl === "string" && t.uiUrl.length > 0 && inferMapPartFromTarget(t) === targetId);
    if (matched) {
      const local = typeof isLocalUi === "function" ? isLocalUi(matched) : false;
      const href = typeof decorateCockpitUrl === "function" ? decorateCockpitUrl(matched.uiUrl, local) : matched.uiUrl;
      return { href, label: "Open " + (matched.uiLabel || matched.name) };
    }
    return null;
  }

  function parseMapHash(rawHash) {
    const cleaned = String(rawHash || "").replace(/^#/, "").trim();
    if (!cleaned) return null;
    if (cleaned === "map" || cleaned === "map-section") return {};
    if (cleaned.startsWith("map=")) {
      const part = decodeURIComponent(cleaned.slice(4)).trim();
      return part ? { component: part } : {};
    }
    const params = new URLSearchParams(cleaned);
    if (params.get("view") === "map" || params.has("map")) {
      const part = (params.get("part") || params.get("map") || "").trim();
      const view = (params.get("view-id") || "").trim();
      const focus = {};
      if (part) focus.component = part;
      if (view) focus.view = view;
      return focus;
    }
    return null;
  }

  function syncWotterMapHash(open, selection) {
    if (suppressMapHashSync) return;
    try {
      const base = (window.location.pathname || "/") + (window.location.search || "");
      if (!open) {
        if (parseMapHash(window.location.hash) !== null) {
          history.replaceState(null, "", base);
          if (typeof syncOpenFullLink === "function") syncOpenFullLink();
        }
        return;
      }
      const nextHash = selection && selection.component
        ? "#map=" + encodeURIComponent(selection.component)
        : "#map";
      if (window.location.hash !== nextHash) {
        history.replaceState(null, "", base + nextHash);
        if (typeof syncOpenFullLink === "function") syncOpenFullLink();
      }
    } catch {
      // Hash mirroring is optional.
    }
  }

  async function ensureMapDialogReady() {
    if (mapDialogController) return mapDialogController;
    if (mapDialogInitPromise) return mapDialogInitPromise;
    if (!mapModalLayerEl || !mapDialogEl || !mapMountEl) return null;

    mapDialogInitPromise = loadMapLibrary().then((mapMod) => {
      if (mapDialogController) return mapDialogController;
      mapHostController = mapMod.createHostMapController({
        mountEl: mapMountEl,
        metaEl: mapMetaEl,
        storageKey: WOTTER_MAP_STORAGE_KEY,
        initialLevel: "tools",
        initialLayers: [
          {
            id: DEFAULT_HEALTH_LAYER_ID,
            name: DEFAULT_HEALTH_LAYER_NAME,
            endpoint: DEFAULT_HEALTH_LAYER_ENDPOINT,
            timeoutMs: typeof mapMod.DEFAULT_LAYER_TIMEOUT_MS === "number" ? mapMod.DEFAULT_LAYER_TIMEOUT_MS : 10000,
            defaultActive: true,
          },
        ],
        loadMap: async () => {
          const res = await fetch("/api/map", { cache: "no-store" });
          if (!res.ok) throw new Error("HTTP " + res.status);
          return await res.json();
        },
        loadLayer: async (desc, opts) => {
          const url = opts && opts.forceRefresh ? desc.endpoint + "?refresh=1" : desc.endpoint;
          const res = await fetch(url, {
            cache: "no-store",
            ...(opts && opts.signal ? { signal: opts.signal } : {}),
          });
          let data = null;
          try { data = await res.json(); } catch { data = null; }
          if (!res.ok || !data || data.status !== "ready") {
            const reason = data && typeof data.reason === "string" && data.reason.trim().length > 0
              ? data.reason.trim()
              : (!res.ok ? "HTTP " + res.status : desc.name + " layer unavailable");
            return { id: desc.id, name: desc.name, status: "unavailable", reason, entries: [] };
          }
          return data;
        },
        resolvePartLink: resolveWotterPartCockpitLink,
        onSelect: (selection) => {
          if (mapDialogController && mapDialogController.isOpen()) {
            syncWotterMapHash(true, selection);
          }
        },
        onSameOriginLinkClick: (href) => {
          if (href.startsWith("#target=") && mapDialogController && mapDialogController.isOpen()) {
            suppressMapHashSync = true;
            try { mapDialogController.close({ restoreFocus: false }); } finally { suppressMapHashSync = false; }
          }
        },
      });
      mapDialogController = mapMod.createMapDialogController({
        modalEl: mapModalLayerEl,
        dialogEl: mapDialogEl,
        scrimEl: mapModalScrimEl,
        closeEl: mapCloseBtnEl,
        refreshEl: mapRefreshBtnEl,
        host: mapHostController,
        onOpenChange: (open, selection) => {
          if (mapOpenBtnEl) mapOpenBtnEl.setAttribute("aria-expanded", open ? "true" : "false");
          syncWotterMapHash(open, selection);
        },
      });
      return mapDialogController;
    }).catch((err) => {
      mapDialogInitPromise = null;
      if (mapMetaEl) mapMetaEl.textContent = "Unavailable";
      const box = el("div", "lc-explain-box bad");
      box.setAttribute("role", "alert");
      const wrap = el("div", "");
      wrap.appendChild(el("strong", "lc-explain-label", "System map unavailable"));
      wrap.appendChild(el("p", "", "Could not load the interface map (" + (err && err.message ? err.message : String(err)) + ")."));
      box.appendChild(wrap);
      mapMountEl.replaceChildren(box);
      return null;
    });
    return mapDialogInitPromise;
  }

  async function openSystemMap(focus) {
    if (typeof closeDetailDrawer === "function" && activeDrawerTargetName) {
      closeDetailDrawer(true);
    }
    const dialog = await ensureMapDialogReady();
    if (!dialog) {
      if (mapModalLayerEl) mapModalLayerEl.hidden = false;
      if (mapOpenBtnEl) mapOpenBtnEl.setAttribute("aria-expanded", "true");
      return;
    }
    await dialog.open(focus);
  }

  function openSystemMapForTarget(item) {
    const partId = inferMapPartFromTarget(item);
    void openSystemMap(partId ? { component: partId } : undefined);
  }

  async function refreshSystemMap(forceRefresh) {
    if (!mapDialogController || !mapDialogController.isOpen()) return;
    await mapDialogController.refresh(Boolean(forceRefresh));
  }

  function applyMapDeepLink() {
    const parsed = parseMapHash(window.location.hash);
    if (parsed !== null) {
      suppressMapHashSync = true;
      void openSystemMap(Object.keys(parsed).length > 0 ? parsed : undefined).finally(() => {
        suppressMapHashSync = false;
      });
      return true;
    }
    if (mapDialogController && mapDialogController.isOpen()) {
      suppressMapHashSync = true;
      try { mapDialogController.close({ restoreFocus: false }); } finally { suppressMapHashSync = false; }
    }
    return false;
  }

  function initSystemMapDialog() {
    if (mapOpenBtnEl) {
      mapOpenBtnEl.addEventListener("click", () => {
        if (mapDialogController && mapDialogController.isOpen()) mapDialogController.close();
        else void openSystemMap();
      });
    }
    window.addEventListener("hashchange", () => {
      applyMapDeepLink();
    });
    applyMapDeepLink();
  }
`
