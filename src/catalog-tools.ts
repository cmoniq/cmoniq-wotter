/** The other tools of the bundled catalog: wotter runs their commands. A test keeps the list equal to the catalog. */
export const CATALOG_TOOLS = [
  "rizzstructions",
  "rattorney",
  "tracehound",
  "squirrelevant",
  "reqcoon",
  "reqflect",
  "quotapus",
  "converseal",
] as const

/** Whether a program is another tool of the catalog, so that running it is a connection of the map. */
export function isOtherCatalogTool(program: string | undefined): program is (typeof CATALOG_TOOLS)[number] {
  return CATALOG_TOOLS.some((tool) => tool === program)
}
