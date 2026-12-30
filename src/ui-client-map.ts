/**
 * Inline browser script fragment mounting `@cmoniq/cmoniq-map` inside wotter's `#map-section`
 * and streaming wotter's live health layer asynchronously from `/api/map/layers/health`.
 *
 * Renders the map structure immediately without waiting for health probes, transitions to
 * "not available" with cleared entries if the health layer fails or times out, and never
 * logs private map names to the browser console.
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
  let mapLayerLoadSeq = 0;
  let mapLayerAbort = null;
  let mapStructureDigest = "";
  let mapAvailableMarks = new Set();
  let mapLayerId = DEFAULT_HEALTH_LAYER_ID;
  let mapLayerName = DEFAULT_HEALTH_LAYER_NAME;
  let mapLayerEndpoint = DEFAULT_HEALTH_LAYER_ENDPOINT;
  let mapLayerTimeoutMs = 10000;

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

  async function loadHealthLayer(forceRefresh) {
    if (!mapController) return;
    const seq = ++mapLayerLoadSeq;
    if (mapLayerAbort) {
      try { mapLayerAbort.abort(); } catch { /* ignore */ }
      mapLayerAbort = null;
    }
    if (forceRefresh) {
      mapController.setLayer({
        id: mapLayerId,
        name: mapLayerName,
        status: "loading",
        startedAtMs: Date.now(),
        timeoutMs: mapLayerTimeoutMs,
        entries: [],
      });
    }
    const abortCtrl = typeof AbortController === "function" ? new AbortController() : null;
    mapLayerAbort = abortCtrl;
    const timeoutId = abortCtrl ? setTimeout(() => abortCtrl.abort(), mapLayerTimeoutMs) : null;
    try {
      const url = forceRefresh ? mapLayerEndpoint + "?refresh=1" : mapLayerEndpoint;
      const res = await fetch(url, {
        cache: "no-store",
        ...(abortCtrl ? { signal: abortCtrl.signal } : {}),
      });
      if (seq !== mapLayerLoadSeq) return;
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (seq !== mapLayerLoadSeq) return;
      if (!res.ok || !data || data.status !== "ready") {
        const reason = data && typeof data.reason === "string" && data.reason.trim().length > 0
          ? data.reason.trim()
          : (!res.ok ? "HTTP " + res.status : "Health layer unavailable");
        mapController.setLayer({
          id: mapLayerId,
          name: mapLayerName,
          status: "unavailable",
          reason,
          timeoutMs: mapLayerTimeoutMs,
          entries: [],
        });
        return;
      }
      mapController.setLayer({
        id: typeof data.id === "string" && data.id.length > 0 ? data.id : mapLayerId,
        name: typeof data.name === "string" && data.name.length > 0 ? data.name : mapLayerName,
        status: "ready",
        checkedAt: data.checkedAt,
        timeoutMs: typeof data.timeoutMs === "number" ? data.timeoutMs : mapLayerTimeoutMs,
        entries: Array.isArray(data.entries) ? data.entries : [],
      });
    } catch (err) {
      if (seq !== mapLayerLoadSeq) return;
      const timedOut = Boolean(err && err.name === "AbortError");
      mapController.setLayer({
        id: mapLayerId,
        name: mapLayerName,
        status: "unavailable",
        reason: timedOut ? "Timed out after " + mapLayerTimeoutMs + " ms" : "Could not reach health layer",
        timeoutMs: mapLayerTimeoutMs,
        entries: [],
      });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (mapLayerAbort === abortCtrl) mapLayerAbort = null;
    }
  }

  async function refreshSystemMap(forceRefresh) {
    if (!mapSectionEl || !mapMountEl) return;
    if (mapController && !forceRefresh) {
      await loadHealthLayer(false);
      return;
    }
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

      const healthDesc = Array.isArray(payload.layers) ? payload.layers[0] : null;
      mapLayerId = healthDesc && typeof healthDesc.id === "string" ? healthDesc.id : DEFAULT_HEALTH_LAYER_ID;
      mapLayerName = healthDesc && typeof healthDesc.name === "string" ? healthDesc.name : DEFAULT_HEALTH_LAYER_NAME;
      mapLayerEndpoint = healthDesc && typeof healthDesc.endpoint === "string" ? healthDesc.endpoint : DEFAULT_HEALTH_LAYER_ENDPOINT;
      mapLayerTimeoutMs =
        healthDesc && typeof healthDesc.timeoutMs === "number"
          ? healthDesc.timeoutMs
          : (typeof mapMod.DEFAULT_LAYER_TIMEOUT_MS === "number" ? mapMod.DEFAULT_LAYER_TIMEOUT_MS : 10000);
      mapAvailableMarks = new Set(Array.isArray(payload.availableMarks) ? payload.availableMarks : []);
      updateMapMetaReadout(payload);

      const nextDigest = computeMapStructureDigest(payload);
      if (!mapController) {
        mapStructureDigest = nextDigest;
        mapController = mapMod.mountMap(mapMountEl, payload.map, {
          initialLevel: "tools",
          warnings: Array.isArray(payload.warnings) ? payload.warnings : [],
          resolveMark: resolveMapPartMark,
          initialLayers: [
            {
              id: mapLayerId,
              name: mapLayerName,
              status: "loading",
              startedAtMs: Date.now(),
              timeoutMs: mapLayerTimeoutMs,
              entries: [],
            },
          ],
          activeLayers: [mapLayerId],
        });
      } else if (nextDigest !== mapStructureDigest) {
        mapStructureDigest = nextDigest;
        mapController.updateMap(payload.map, Array.isArray(payload.warnings) ? payload.warnings : []);
      }
      await loadHealthLayer(Boolean(forceRefresh));
    } catch (err) {
      if (seq !== mapLoadSeq) return;
      if (mapController) {
        await loadHealthLayer(Boolean(forceRefresh));
        return;
      }
      if (mapMetaEl) mapMetaEl.textContent = "Unavailable";
      renderMapUnavailableFallback("Could not load the interface map (" + (err && err.message ? err.message : String(err)) + ").");
    }
  }
`
