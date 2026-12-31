/**
 * Inline browser script fragment mounting `@cmoniq/cmoniq-map` inside wotter's `#map-section`,
 * streaming wotter's live `Health` layer asynchronously on load, and lazily fetching opt-in
 * sibling layers (such as `reqcoon`'s `Requirements` and `Workflows`) only when switched on.
 *
 * Renders the map structure immediately without waiting for any layer probe, transitions to
 * "not available" with cleared entries if a layer fails or times out, and never logs private
 * map names to the browser console.
 */
import { HEALTH_LAYER_ENDPOINT, HEALTH_LAYER_ID, HEALTH_LAYER_NAME } from "./ui-map.js"

/** Browser script fragment wired into `ui-page.ts` inside the enclosing cockpit IIFE. */
export const CLIENT_MAP_SCRIPT = `
  const mapSectionEl = document.getElementById("map-section");
  const mapMountEl = document.getElementById("map-mount");
  const mapMetaEl = document.getElementById("map-meta");
  const DEFAULT_HEALTH_LAYER_ID = ${JSON.stringify(HEALTH_LAYER_ID)};
  const DEFAULT_HEALTH_LAYER_NAME = ${JSON.stringify(HEALTH_LAYER_NAME)};
  const DEFAULT_HEALTH_LAYER_ENDPOINT = ${JSON.stringify(HEALTH_LAYER_ENDPOINT)};

  let mapModulePromise = null;
  let mapController = null;
  let mapLoadSeq = 0;
  let mapStructureDigest = "";
  let mapAvailableMarks = new Set();
  let mapLayers = [
    {
      id: DEFAULT_HEALTH_LAYER_ID,
      name: DEFAULT_HEALTH_LAYER_NAME,
      endpoint: DEFAULT_HEALTH_LAYER_ENDPOINT,
      timeoutMs: 10000,
      defaultActive: true,
    },
  ];
  let mapActiveLayerIds = new Set([DEFAULT_HEALTH_LAYER_ID]);
  const mapLayerSeq = new Map();
  const mapLayerAborts = new Map();
  const mapLayerLoaded = new Set();

  function loadMapLibrary() {
    if (!mapModulePromise) {
      mapModulePromise = import("/assets/cmoniq-map/index.js");
    }
    return mapModulePromise;
  }

  function resolveMapPartMark(item) {
    if (!item || typeof item.mark !== "string" || !mapAvailableMarks.has(item.mark)) return null;
    return "/assets/brands/mark-" + encodeURIComponent(item.mark) + ".svg";
  }

  function updateMapMetaReadout(payload) {
    if (!mapMetaEl || !payload || !payload.map || !payload.map.tools) return;
    const partCount = Array.isArray(payload.map.tools.components) ? payload.map.tools.components.length : 0;
    const edgeCount = Array.isArray(payload.map.tools.interfaces) ? payload.map.tools.interfaces.length : 0;
    const summary = partCount + (partCount === 1 ? " part" : " parts") + " · " + edgeCount + (edgeCount === 1 ? " connection" : " connections");
    mapMetaEl.textContent = payload.privateMapError
      ? summary + " · private map unreadable"
      : summary;
  }

  function computeMapStructureDigest(payload) {
    if (!payload || !payload.map) return "";
    return JSON.stringify({
      map: payload.map,
      warnings: payload.warnings || [],
      availableMarks: payload.availableMarks || [],
    });
  }

  function renderMapUnavailableFallback(message) {
    if (!mapMountEl) return;
    const box = el("div", "lc-explain-box bad");
    box.setAttribute("role", "alert");
    const wrap = el("div", "");
    wrap.appendChild(el("strong", "lc-explain-label", "System map unavailable"));
    wrap.appendChild(el("p", "", message));
    box.appendChild(wrap);
    mapMountEl.replaceChildren(box);
  }

  function abortMapLayerLoad(layerId) {
    mapLayerSeq.set(layerId, (mapLayerSeq.get(layerId) || 0) + 1);
    const prevAbort = mapLayerAborts.get(layerId);
    if (prevAbort) {
      try { prevAbort.abort(); } catch { /* ignore */ }
      mapLayerAborts.delete(layerId);
    }
  }

  async function loadMapLayer(desc, forceRefresh, showLoading) {
    if (!mapController || !desc || !desc.id || !desc.endpoint) return;
    const seq = (mapLayerSeq.get(desc.id) || 0) + 1;
    mapLayerSeq.set(desc.id, seq);

    const prevAbort = mapLayerAborts.get(desc.id);
    if (prevAbort) {
      try { prevAbort.abort(); } catch { /* ignore */ }
      mapLayerAborts.delete(desc.id);
    }

    const timeoutMs = typeof desc.timeoutMs === "number" ? desc.timeoutMs : 10000;
    if (showLoading) {
      mapController.setLayer({
        id: desc.id,
        name: desc.name,
        status: "loading",
        startedAtMs: Date.now(),
        timeoutMs,
        entries: [],
      });
    }

    const abortCtrl = typeof AbortController === "function" ? new AbortController() : null;
    if (abortCtrl) mapLayerAborts.set(desc.id, abortCtrl);
    const timeoutId = abortCtrl ? setTimeout(() => abortCtrl.abort(), timeoutMs) : null;

    try {
      const url = forceRefresh ? desc.endpoint + "?refresh=1" : desc.endpoint;
      const res = await fetch(url, {
        cache: "no-store",
        ...(abortCtrl ? { signal: abortCtrl.signal } : {}),
      });
      if (mapLayerSeq.get(desc.id) !== seq) return;
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (mapLayerSeq.get(desc.id) !== seq) return;
      if (!res.ok || !data || data.status !== "ready") {
        mapLayerLoaded.delete(desc.id);
        const reason = data && typeof data.reason === "string" && data.reason.trim().length > 0
          ? data.reason.trim()
          : (!res.ok ? "HTTP " + res.status : desc.name + " layer unavailable");
        mapController.setLayer({
          id: desc.id,
          name: desc.name,
          status: "unavailable",
          reason,
          timeoutMs,
          entries: [],
        });
        return;
      }
      mapLayerLoaded.add(desc.id);
      mapController.setLayer({
        id: desc.id,
        name: typeof data.name === "string" && data.name.length > 0 ? data.name : desc.name,
        status: "ready",
        checkedAt: data.checkedAt,
        timeoutMs: typeof data.timeoutMs === "number" ? data.timeoutMs : timeoutMs,
        entries: Array.isArray(data.entries) ? data.entries : [],
        connections: Array.isArray(data.connections) ? data.connections : [],
        ...(Array.isArray(data.lenses) ? { lenses: data.lenses } : {}),
      });
    } catch (err) {
      if (mapLayerSeq.get(desc.id) !== seq) return;
      mapLayerLoaded.delete(desc.id);
      const timedOut = Boolean(err && err.name === "AbortError");
      mapController.setLayer({
        id: desc.id,
        name: desc.name,
        status: "unavailable",
        reason: timedOut ? "Timed out after " + timeoutMs + " ms" : "Could not reach " + desc.name + " layer",
        timeoutMs,
        entries: [],
      });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (mapLayerAborts.get(desc.id) === abortCtrl) mapLayerAborts.delete(desc.id);
    }
  }

  function handleMapSelectionChange(selectionState) {
    const prevActive = mapActiveLayerIds;
    const nextActive = new Set(
      Array.isArray(selectionState && selectionState.activeLayers) ? selectionState.activeLayers : [],
    );
    mapActiveLayerIds = nextActive;
    for (const desc of mapLayers) {
      const wasActive = prevActive.has(desc.id);
      const isActive = nextActive.has(desc.id);
      if (!wasActive && isActive && !mapLayerLoaded.has(desc.id)) {
        void loadMapLayer(desc, false, true);
      } else if (wasActive && !isActive && mapLayerAborts.has(desc.id)) {
        abortMapLayerLoad(desc.id);
        if (!mapLayerLoaded.has(desc.id) && mapController) {
          mapController.setLayer({
            id: desc.id,
            name: desc.name,
            status: "ready",
            timeoutMs: desc.timeoutMs,
            entries: [],
          });
        }
      }
    }
  }

  async function loadActiveMapLayers(forceRefresh, showLoading) {
    if (!mapController) return;
    const controllerState = mapController.getState();
    const activeIds = new Set(
      Array.isArray(controllerState && controllerState.activeLayers)
        ? controllerState.activeLayers
        : Array.from(mapActiveLayerIds),
    );
    mapActiveLayerIds = activeIds;
    if (forceRefresh) {
      for (const desc of mapLayers) {
        if (!activeIds.has(desc.id)) mapLayerLoaded.delete(desc.id);
      }
    }
    const activeDescs = mapLayers.filter((desc) => activeIds.has(desc.id));
    await Promise.all(activeDescs.map((desc) => loadMapLayer(desc, forceRefresh, showLoading)));
  }

  async function refreshSystemMap(forceRefresh) {
    if (!mapSectionEl || !mapMountEl) return;
    const seq = ++mapLoadSeq;
    try {
      const [mapMod, res] = await Promise.all([
        loadMapLibrary(),
        fetch("/api/map", { cache: "no-store" }),
      ]);
      if (seq !== mapLoadSeq) return;
      if (!res.ok) throw new Error("HTTP " + res.status);
      const payload = await res.json();
      if (seq !== mapLoadSeq) return;

      const fallbackTimeout =
        typeof mapMod.DEFAULT_LAYER_TIMEOUT_MS === "number" ? mapMod.DEFAULT_LAYER_TIMEOUT_MS : 10000;
      if (Array.isArray(payload.layers) && payload.layers.length > 0) {
        mapLayers = payload.layers
          .filter((item) => item && typeof item.id === "string" && typeof item.endpoint === "string")
          .map((item) => ({
            id: item.id,
            name: typeof item.name === "string" && item.name.length > 0 ? item.name : item.id,
            endpoint: item.endpoint,
            timeoutMs: typeof item.timeoutMs === "number" ? item.timeoutMs : fallbackTimeout,
            defaultActive: item.defaultActive !== false,
          }));
      }
      mapAvailableMarks = new Set(Array.isArray(payload.availableMarks) ? payload.availableMarks : []);
      updateMapMetaReadout(payload);

      const nextDigest = computeMapStructureDigest(payload);
      if (!mapController) {
        mapStructureDigest = nextDigest;
        const initialActive = mapLayers.filter((desc) => desc.defaultActive).map((desc) => desc.id);
        mapActiveLayerIds = new Set(initialActive);
        const initialLayers = mapLayers.map((desc) =>
          mapActiveLayerIds.has(desc.id)
            ? {
                id: desc.id,
                name: desc.name,
                status: "loading",
                startedAtMs: Date.now(),
                timeoutMs: desc.timeoutMs,
                entries: [],
              }
            : {
                id: desc.id,
                name: desc.name,
                status: "ready",
                timeoutMs: desc.timeoutMs,
                entries: [],
              },
        );
        mapController = mapMod.mountMap(mapMountEl, payload.map, {
          initialLevel: "tools",
          warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
          resolveMark: resolveMapPartMark,
          initialLayers,
          activeLayers: initialActive,
          onSelect: handleMapSelectionChange,
        });
      } else if (nextDigest !== mapStructureDigest) {
        mapStructureDigest = nextDigest;
        mapController.updateMap(payload.map, Array.isArray(payload.warnings) ? payload.warnings : []);
      }
      await loadActiveMapLayers(Boolean(forceRefresh), Boolean(forceRefresh));
    } catch (err) {
      if (seq !== mapLoadSeq) return;
      if (mapController) {
        await loadActiveMapLayers(Boolean(forceRefresh), Boolean(forceRefresh));
        return;
      }
      if (mapMetaEl) mapMetaEl.textContent = "Unavailable";
      renderMapUnavailableFallback("Could not load the interface map (" + (err && err.message ? err.message : String(err)) + ").");
    }
  }
`
