import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

/** Visual brand metadata for a UI target in wotter's launchers, switcher, and detail drawer. */
export interface UiBrandSpec {
  readonly kind: "lockup" | "cmoniq" | "icon"
  /** Brand slug matching `lockups/{dark,light}/<slug>.svg` and `boxed/<slug>.svg`. */
  readonly slug?: string
  /** Built-in stroke-only SVG icon key for external self-hosted services. */
  readonly iconKey?: string
  /** Optional concise qualifier rendered beside a shared brandmark (e.g. `Site Preview`, `Docs`). */
  readonly subLabel?: string
}

/** Core Cmoniq brand slugs bundled into `dist/assets/brands/` for standalone offline builds. */
export const BUNDLED_BRAND_SLUGS: readonly string[] = [
  "benchhound",
  "board",
  "converseal",
  "pigeonhold",
  "quotapus",
  "rattorney",
  "reqcoon",
  "rizzstructions",
  "squirrelevant",
  "taskybara",
  "tracehound",
  "tracehound-pro",
  "wotter",
]

/** Crisp 18x18 stroke-only Ligne Claire icons for non-Cmoniq board/external services (zero raw colours). */
export const EXTERNAL_SERVICE_ICONS: Readonly<Record<string, string>> = {
  forgejo:
    '<svg class="wot-service-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="5" r="2.2"/><circle cx="14" cy="5" r="2.2"/><circle cx="6" cy="15" r="2.2"/><path d="M6 7.2v5.6M14 7.2c0 3.2-2.6 4.4-8 4.4"/></svg>',
  mail:
    '<svg class="wot-service-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4.5" width="15" height="11" rx="2"/><path d="M3.2 5.4L10 10.6l6.8-5.2"/></svg>',
  photos:
    '<svg class="wot-service-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><circle cx="7.2" cy="7.8" r="1.4"/><path d="M3.2 14.5l4.2-4.2 3.1 3 2.5-2.4 3.8 3.6"/></svg>',
  vault:
    '<svg class="wot-service-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2.5l6.5 2.4v4.7c0 4.2-2.8 6.8-6.5 8-3.7-1.2-6.5-3.8-6.5-8V4.9L10 2.5z"/><circle cx="10" cy="9.2" r="1.5"/><path d="M10 10.7v2.4"/></svg>',
  ntfy:
    '<svg class="wot-service-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 13.5H5l1.2-1.8V8.8a3.8 3.8 0 0 1 7.6 0v2.9L15 13.5z"/><path d="M8.4 15.6a1.8 1.8 0 0 0 3.2 0"/></svg>',
  globe:
    '<svg class="wot-service-ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7.2"/><path d="M2.8 10h14.4M10 2.8c2.2 2 3.2 4.5 3.2 7.2s-1 5.2-3.2 7.2c-2.2-2-3.2-4.5-3.2-7.2s1-5.2 3.2-7.2z"/></svg>',
}

/** Resolve the canonical brandmark lockup or service icon for any wotter target or sibling cockpit key. */
export function resolveUiBrand(name: string, uiLabel?: string): UiBrandSpec {
  const key = `${name} ${uiLabel ?? ""}`.toLowerCase()
  if (name === "reqcoon-ui" || name === "reqcoon" || key.includes("reqcoon")) {
    return { kind: "lockup", slug: "reqcoon", subLabel: "Cockpit" }
  }
  if (name === "rizzstructions-ui" || name === "rizzstructions" || key.includes("rizzstructions")) {
    return { kind: "lockup", slug: "rizzstructions", subLabel: "Studio" }
  }
  if (name === "rattorney-ui" || name === "rattorney" || key.includes("rattorney")) {
    return { kind: "lockup", slug: "rattorney", subLabel: "Tasks" }
  }
  if (name === "tracehound-ui" || name === "tracehound-pro" || name === "tracehound" || key.includes("tracehound")) {
    return { kind: "lockup", slug: "tracehound-pro" }
  }
  if (name === "board-outbox" || name === "pigeonhold" || key.includes("pigeonhold")) {
    return { kind: "lockup", slug: "pigeonhold", subLabel: "Outbox" }
  }
  if (name === "benchhound" || key.includes("benchhound")) {
    return { kind: "lockup", slug: "benchhound" }
  }
  if (name === "converseal" || key.includes("converseal")) {
    return { kind: "lockup", slug: "converseal" }
  }
  if (name === "quotapus" || key.includes("quotapus")) {
    return { kind: "lockup", slug: "quotapus" }
  }
  if (name === "squirrelevant" || key.includes("squirrelevant")) {
    return { kind: "lockup", slug: "squirrelevant" }
  }
  if (name === "taskybara" || key.includes("taskybara")) {
    return { kind: "lockup", slug: "taskybara" }
  }
  if (name === "wotter") {
    return { kind: "lockup", slug: "wotter" }
  }
  if (name === "cmoniq-design-preview") {
    return { kind: "cmoniq", subLabel: "Design Preview" }
  }
  if (name === "cmoniq-site-preview") {
    return { kind: "cmoniq", subLabel: "Site Preview" }
  }
  if (name === "cmoniq-site") {
    return { kind: "cmoniq", subLabel: "Site" }
  }
  if (name === "board-docs") {
    return { kind: "lockup", slug: "board", subLabel: "Docs" }
  }
  if (name === "board-ai") {
    return { kind: "lockup", slug: "board", subLabel: "OpenCode" }
  }
  if (name === "board-homepage") {
    return { kind: "lockup", slug: "board", subLabel: "Homepage" }
  }
  if (name === "board-forgejo" || key.includes("forgejo")) return { kind: "icon", iconKey: "forgejo" }
  if (name === "board-mail" || key.includes("webmail")) return { kind: "icon", iconKey: "mail" }
  if (name === "board-photos" || key.includes("immich") || key.includes("photo")) return { kind: "icon", iconKey: "photos" }
  if (name === "board-vault" || key.includes("vault")) return { kind: "icon", iconKey: "vault" }
  if (name === "board-ntfy" || key.includes("ntfy")) return { kind: "icon", iconKey: "ntfy" }
  return { kind: "icon", iconKey: "globe" }
}

/**
 * Load a strictly allowlisted brand SVG served under `/assets/brands/<file>`.
 * Supports `lockup-<slug>-dark.svg`, `lockup-<slug>-light.svg`, `mark-<slug>.svg`, and `cmoniq-wordmark.svg`.
 */
export function loadBrandAssetSvg(filename: string, repoRoot?: string | null): string | null {
  if (!/^[a-z0-9-]+\.svg$/.test(filename)) return null
  const candidates: string[] = []
  if (filename === "cmoniq-wordmark.svg") {
    if (repoRoot) candidates.push(resolve(repoRoot, "05_documentation/00_site/static/system-map/assets/cmoniq-wordmark.svg"))
    candidates.push(resolve(import.meta.dirname, "../assets/brands/cmoniq-wordmark.svg"))
  } else {
    const lockupMatch = /^lockup-([a-z0-9-]+)-(dark|light)\.svg$/.exec(filename)
    if (lockupMatch) {
      const [, slug, theme] = lockupMatch
      if (repoRoot) candidates.push(resolve(repoRoot, `05_documentation/00_site/static/img/brand-marks/lockups/${theme}/${slug}.svg`))
      candidates.push(resolve(import.meta.dirname, `../assets/brands/${filename}`))
      if (slug === "wotter") candidates.push(resolve(import.meta.dirname, `../../design-system/lockup-${theme}.svg`))
    } else {
      const markMatch = /^mark-([a-z0-9-]+)\.svg$/.exec(filename)
      if (!markMatch) return null
      const [, slug] = markMatch
      if (repoRoot) candidates.push(resolve(repoRoot, `05_documentation/00_site/static/img/brand-marks/boxed/${slug}.svg`))
      candidates.push(resolve(import.meta.dirname, `../assets/brands/${filename}`))
    }
  }
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8")
  }
  return null
}

/** Browser-side brandmark resolver & renderer fragment consumed by `ui-client-script.ts`. */
export const CLIENT_BRAND_SCRIPT = `
  const SERVICE_ICONS = ${JSON.stringify(EXTERNAL_SERVICE_ICONS)};

  function resolveBrandSpec(name, uiLabel) {
    const rawName = String(name || "");
    const key = (rawName + " " + String(uiLabel || "")).toLowerCase();
    if (rawName === "reqcoon-ui" || rawName === "reqcoon" || key.includes("reqcoon")) return { kind: "lockup", slug: "reqcoon", subLabel: "Cockpit" };
    if (rawName === "rizzstructions-ui" || rawName === "rizzstructions" || key.includes("rizzstructions")) return { kind: "lockup", slug: "rizzstructions", subLabel: "Studio" };
    if (rawName === "rattorney-ui" || rawName === "rattorney" || key.includes("rattorney")) return { kind: "lockup", slug: "rattorney", subLabel: "Tasks" };
    if (rawName === "tracehound-ui" || rawName === "tracehound-pro" || rawName === "tracehound" || key.includes("tracehound")) return { kind: "lockup", slug: "tracehound-pro" };
    if (rawName === "board-outbox" || rawName === "pigeonhold" || key.includes("pigeonhold")) return { kind: "lockup", slug: "pigeonhold", subLabel: "Outbox" };
    if (rawName === "benchhound" || key.includes("benchhound")) return { kind: "lockup", slug: "benchhound" };
    if (rawName === "converseal" || key.includes("converseal")) return { kind: "lockup", slug: "converseal" };
    if (rawName === "quotapus" || key.includes("quotapus")) return { kind: "lockup", slug: "quotapus" };
    if (rawName === "squirrelevant" || key.includes("squirrelevant")) return { kind: "lockup", slug: "squirrelevant" };
    if (rawName === "taskybara" || key.includes("taskybara")) return { kind: "lockup", slug: "taskybara" };
    if (rawName === "wotter") return { kind: "lockup", slug: "wotter" };
    if (rawName === "cmoniq-design-preview") return { kind: "cmoniq", subLabel: "Design Preview" };
    if (rawName === "cmoniq-site-preview") return { kind: "cmoniq", subLabel: "Site Preview" };
    if (rawName === "cmoniq-site") return { kind: "cmoniq", subLabel: "Site" };
    if (rawName === "board-docs") return { kind: "lockup", slug: "board", subLabel: "Docs" };
    if (rawName === "board-ai") return { kind: "lockup", slug: "board", subLabel: "OpenCode" };
    if (rawName === "board-homepage") return { kind: "lockup", slug: "board", subLabel: "Homepage" };
    if (rawName === "board-forgejo" || key.includes("forgejo")) return { kind: "icon", iconKey: "forgejo" };
    if (rawName === "board-mail" || key.includes("webmail")) return { kind: "icon", iconKey: "mail" };
    if (rawName === "board-photos" || key.includes("immich") || key.includes("photo")) return { kind: "icon", iconKey: "photos" };
    if (rawName === "board-vault" || key.includes("vault")) return { kind: "icon", iconKey: "vault" };
    if (rawName === "board-ntfy" || key.includes("ntfy")) return { kind: "icon", iconKey: "ntfy" };
    return { kind: "icon", iconKey: "globe" };
  }

  function appendBrandIdentity(container, name, uiLabel) {
    const brand = resolveBrandSpec(name, uiLabel);
    if (brand.kind === "lockup" && brand.slug) {
      const wrap = el("span", "lc-brand-lockup wot-launch-lockup");
      const darkImg = document.createElement("img");
      darkImg.className = "lc-brand-lockup-img is-dark";
      darkImg.src = "/assets/brands/lockup-" + brand.slug + "-dark.svg";
      darkImg.alt = uiLabel;
      darkImg.height = 26;
      const lightImg = document.createElement("img");
      lightImg.className = "lc-brand-lockup-img is-light";
      lightImg.src = "/assets/brands/lockup-" + brand.slug + "-light.svg";
      lightImg.alt = uiLabel;
      lightImg.height = 26;
      wrap.append(darkImg, lightImg);
      container.appendChild(wrap);
      if (brand.subLabel) container.appendChild(el("span", "lc-bar-sub", brand.subLabel));
      container.appendChild(el("span", "sr-only", uiLabel));
      return;
    }
    if (brand.kind === "cmoniq") {
      const img = document.createElement("img");
      img.className = "wot-cmoniq-mark";
      img.src = "/assets/brands/cmoniq-wordmark.svg";
      img.alt = uiLabel;
      img.height = 20;
      container.appendChild(img);
      if (brand.subLabel) container.appendChild(el("span", "lc-bar-sub", brand.subLabel));
      container.appendChild(el("span", "sr-only", uiLabel));
      return;
    }
    const svg = SERVICE_ICONS[brand.iconKey || "globe"] || SERVICE_ICONS.globe;
    container.insertAdjacentHTML("beforeend", svg);
    container.appendChild(el("h4", "", uiLabel));
  }
`
