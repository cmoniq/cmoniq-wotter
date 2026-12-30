import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

/** Visual brand metadata for a UI target in wotter's launchers, switcher, rows, and detail drawer. */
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
  "cmon-logging",
  "converseal",
  "ide-adapter",
  "lockodile",
  "quotapus",
  "quotapus-pro",
  "rattorney",
  "readmeerkat",
  "redactor",
  "reqcoon",
  "reqflect",
  "reqoncile",
  "rizzler",
  "rizzstructions",
  "squirrelevant",
  "taskybara",
  "tracehound",
  "tracehound-pro",
  "wotter",
]

/** Ordered Cmoniq brand match rules: longer/more-specific slugs first so `-pro` never matches base slug. */
const TOOL_SLUG_RULES: readonly (readonly [string, string?])[] = [
  ["tracehound-pro", undefined],
  ["quotapus-pro", undefined],
  ["rizzstructions", "Studio"],
  ["squirrelevant", undefined],
  ["cmon-logging", undefined],
  ["ide-adapter", undefined],
  ["readmeerkat", undefined],
  ["benchhound", undefined],
  ["converseal", undefined],
  ["tracehound", undefined],
  ["rattorney", "Tasks"],
  ["lockodile", undefined],
  ["taskybara", undefined],
  ["reqoncile", undefined],
  ["quotapus", undefined],
  ["redactor", undefined],
  ["reqflect", undefined],
  ["reqcoon", "Cockpit"],
  ["rizzler", undefined],
  ["wotter", undefined],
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
  if (name === "tracehound-ui") return { kind: "lockup", slug: "tracehound-pro" }
  if (name === "board-outbox") return { kind: "icon", iconKey: "mail" }
  if (name === "cmoniq-design-preview") return { kind: "cmoniq", subLabel: "Site Design" }
  if (name === "cmoniq-tools-design-preview") return { kind: "cmoniq", subLabel: "Tools Design" }
  if (name === "cmoniq-site-preview") return { kind: "cmoniq", subLabel: "Site Preview" }
  if (name === "cmoniq-site") return { kind: "cmoniq", subLabel: "Site" }
  if (name === "board-docs") return { kind: "lockup", slug: "board", subLabel: "Docs" }
  if (name === "board-ai") return { kind: "lockup", slug: "board", subLabel: "OpenCode" }
  if (name === "board-homepage") return { kind: "lockup", slug: "board", subLabel: "Homepage" }
  for (const [slug, subLabel] of TOOL_SLUG_RULES) {
    if (name === slug || key.includes(slug)) {
      return subLabel ? { kind: "lockup", slug, subLabel } : { kind: "lockup", slug }
    }
  }
  if (name === "board-forgejo" || key.includes("forgejo")) return { kind: "icon", iconKey: "forgejo" }
  if (name === "board-mail" || key.includes("webmail")) return { kind: "icon", iconKey: "mail" }
  if (name === "board-photos" || key.includes("immich") || key.includes("photo")) return { kind: "icon", iconKey: "photos" }
  if (name === "board-vault" || key.includes("vault")) return { kind: "icon", iconKey: "vault" }
  if (name === "board-ntfy" || key.includes("ntfy")) return { kind: "icon", iconKey: "ntfy" }
  return { kind: "icon", iconKey: "globe" }
}

/**
 * Return true when a boxed brand mark SVG (`mark-<slug>.svg`) exists for `slug`
 * in the repository or bundled assets without reading or logging its content.
 */
export function hasBrandMarkAsset(slug: string, repoRoot?: string | null): boolean {
  if (!/^[a-z0-9-]+$/.test(slug)) return false
  const filename = `mark-${slug}.svg`
  if (repoRoot && existsSync(resolve(repoRoot, `05_documentation/00_site/static/img/brand-marks/boxed/${slug}.svg`))) {
    return true
  }
  return existsSync(resolve(import.meta.dirname, `../assets/brands/${filename}`))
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
  const TOOL_SLUG_RULES = ${JSON.stringify(TOOL_SLUG_RULES)};

  function resolveBrandSpec(name, uiLabel) {
    const rawName = String(name || "");
    const key = (rawName + " " + String(uiLabel || "")).toLowerCase();
    if (rawName === "tracehound-ui") return { kind: "lockup", slug: "tracehound-pro" };
    if (rawName === "board-outbox") return { kind: "icon", iconKey: "mail" };
    if (rawName === "cmoniq-design-preview") return { kind: "cmoniq", subLabel: "Site Design" };
    if (rawName === "cmoniq-tools-design-preview") return { kind: "cmoniq", subLabel: "Tools Design" };
    if (rawName === "cmoniq-site-preview") return { kind: "cmoniq", subLabel: "Site Preview" };
    if (rawName === "cmoniq-site") return { kind: "cmoniq", subLabel: "Site" };
    if (rawName === "board-docs") return { kind: "lockup", slug: "board", subLabel: "Docs" };
    if (rawName === "board-ai") return { kind: "lockup", slug: "board", subLabel: "OpenCode" };
    if (rawName === "board-homepage") return { kind: "lockup", slug: "board", subLabel: "Homepage" };
    for (const [slug, subLabel] of TOOL_SLUG_RULES) {
      if (rawName === slug || key.includes(slug)) {
        return subLabel ? { kind: "lockup", slug, subLabel } : { kind: "lockup", slug };
      }
    }
    if (rawName === "board-forgejo" || key.includes("forgejo")) return { kind: "icon", iconKey: "forgejo" };
    if (rawName === "board-mail" || key.includes("webmail")) return { kind: "icon", iconKey: "mail" };
    if (rawName === "board-photos" || key.includes("immich") || key.includes("photo")) return { kind: "icon", iconKey: "photos" };
    if (rawName === "board-vault" || key.includes("vault")) return { kind: "icon", iconKey: "vault" };
    if (rawName === "board-ntfy" || key.includes("ntfy")) return { kind: "icon", iconKey: "ntfy" };
    return { kind: "icon", iconKey: "globe" };
  }

  function makeRowBrandMark(item, size) {
    const brand = resolveBrandSpec(item.name, item.uiLabel);
    if (brand.kind !== "lockup" || !brand.slug) return null;
    const px = size || 20;
    const mark = document.createElement("img");
    mark.className = px >= 24 ? "wot-drawer-mark" : "lc-inventory-mark";
    mark.src = "/assets/brands/mark-" + brand.slug + ".svg";
    mark.alt = "";
    mark.width = px;
    mark.height = px;
    return mark;
  }

  function appendBrandIdentity(container, name, uiLabel) {
    const brand = resolveBrandSpec(name, uiLabel);
    if (brand.kind === "lockup" && brand.slug) {
      const wrap = el("span", "lc-brand-lockup");
      const darkImg = document.createElement("img");
      darkImg.className = "lc-brand-lockup-img is-dark";
      darkImg.src = "/assets/brands/lockup-" + brand.slug + "-dark.svg";
      darkImg.alt = uiLabel;
      darkImg.height = 24;
      const lightImg = document.createElement("img");
      lightImg.className = "lc-brand-lockup-img is-light";
      lightImg.src = "/assets/brands/lockup-" + brand.slug + "-light.svg";
      lightImg.alt = uiLabel;
      lightImg.height = 24;
      wrap.append(darkImg, lightImg);
      container.appendChild(wrap);
      container.appendChild(el("span", "sr-only", uiLabel));
      return brand.subLabel || "";
    }
    if (brand.kind === "cmoniq") {
      const img = document.createElement("img");
      img.className = "wot-cmoniq-mark";
      img.src = "/assets/brands/cmoniq-wordmark.svg";
      img.alt = uiLabel;
      img.height = 20;
      container.appendChild(img);
      container.appendChild(el("span", "sr-only", uiLabel));
      return brand.subLabel || "";
    }
    const svg = SERVICE_ICONS[brand.iconKey || "globe"] || SERVICE_ICONS.globe;
    container.insertAdjacentHTML("beforeend", svg);
    container.appendChild(el("span", "lc-launcher-label", uiLabel));
    return brand.subLabel || "";
  }
`
