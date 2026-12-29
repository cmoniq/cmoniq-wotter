/**
 * Where and when agent sessions ran, read from the session stores of the agentic IDEs (SRQ-WOT-017).
 *
 * A session store also holds prompts, answers and titles. Only the working directory and the time of
 * a session leave this module. An error leaves it as a code, because its message can quote the store.
 */
import { existsSync, readdirSync, statSync } from "node:fs"
import { open } from "node:fs/promises"
import { join, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { homeDir, xdgDataHome } from "@cmoniq/cmoniq-config"
import { AGENTIC_IDES, type AgenticIde } from "@cmoniq/cmoniq-ide-adapter"

/** Everything that is taken from a session store about one agent session. */
export interface AgentSession {
  readonly directory: string
  readonly lastActiveMs: number
}

/** A session store that could not be read, or not to its end. */
export interface UnreadableStore {
  readonly ide: AgenticIde
  readonly path: string
  readonly cause: string
}

interface SessionStore {
  readonly path: string
  readonly read: (sinceMs: number) => AsyncIterable<AgentSession>
}

const UNKNOWN_FORMAT = "unknown format"

type JsonObject = Readonly<Record<string, unknown>>

/** The working directory that a line of a transcript names; `null` when the transcript is none of a session of its own. */
type ReadDirectory = (line: JsonObject) => string | null | undefined

function parseObject(text: string): JsonObject {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null ? (value as JsonObject) : {}
  } catch {
    return {}
  }
}

/** The transcripts that lie exactly `levels` below a folder. */
function listTranscripts(folder: string, levels: number): string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".jsonl") && name.split(sep).length === levels)
    .map((name) => join(folder, name))
}

async function* readTranscripts(paths: readonly string[], readDirectory: ReadDirectory, sinceMs: number): AsyncGenerator<AgentSession> {
  for (const path of paths) {
    const lastActiveMs = statSync(path).mtimeMs
    if (lastActiveMs < sinceMs) continue
    const file = await open(path)
    try {
      for await (const line of file.readLines()) {
        const directory = readDirectory(parseObject(line))
        if (directory === undefined) continue
        if (directory !== null) yield { directory, lastActiveMs }
        break
      }
    } finally {
      await file.close()
    }
  }
}

/** The tables of one IDE, each with the name of the column that holds the id, the place, the time and the parent of a session. */
interface SessionTables {
  readonly files: readonly string[]
  readonly tables: readonly string[]
  readonly id: string
  readonly directory: string
  readonly time: string
  readonly parent: string
  readonly toDirectories: (value: string) => readonly string[]
}

/** Without a `-wal` file no program has the database open; `immutable` then keeps SQLite from leaving files beside it. */
function toReadOnlyLocation(file: string): string {
  return existsSync(`${file}-wal`) ? file : `${pathToFileURL(file).href}?immutable=1`
}

async function* readSessionTables(store: SessionTables, sinceMs: number): AsyncGenerator<AgentSession> {
  const [first, ...others] = store.files.filter((file) => existsSync(file))
  if (first === undefined) return
  const { DatabaseSync } = await import("node:sqlite")
  const database = new DatabaseSync(toReadOnlyLocation(first), { readOnly: true })
  try {
    others.forEach((file, index) => database.prepare(`ATTACH ? AS copy${index}`).run(toReadOnlyLocation(file)))
    const sources = ["main", ...others.map((_, index) => `copy${index}`)].flatMap((schema) =>
      store.tables
        .filter((table) => database.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(table))
        .map((table) => `SELECT ${store.id} AS id, ${store.directory} AS place, ${store.time} AS time, ${store.parent} AS parent FROM ${schema}.${table}`),
    )
    if (sources.length === 0) throw new Error(UNKNOWN_FORMAT)
    // An IDE can hold a session more than once. SQLite merges the copies, so the id stays in the database.
    const merged = `SELECT place, MAX(time) AS time FROM (${sources.join(" UNION ALL ")}) WHERE COALESCE(parent, '') = '' GROUP BY id`
    for (const { place, time } of database.prepare(merged).all()) {
      const lastActiveMs = typeof time === "number" ? time : Date.parse(String(time))
      if (Number.isNaN(lastActiveMs)) throw new Error(UNKNOWN_FORMAT)
      if (lastActiveMs < sinceMs) continue
      for (const directory of store.toDirectories(String(place))) yield { directory, lastActiveMs }
    }
  } finally {
    database.close()
  }
}

/** The folders of a workspace, which are written as a JSON list of URLs; a folder of another computer is left out. */
function toLocalFolders(urls: string): string[] {
  return (JSON.parse(urls) as string[])
    .map((url) => new URL(url))
    .filter((url) => url.protocol === "file:" && url.host === "")
    .map((url) => fileURLToPath(url))
}

const asDirectory = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)

/** The session store of every agentic IDE. */
const SESSION_STORES: Readonly<Record<AgenticIde, (env: NodeJS.ProcessEnv) => SessionStore>> = {
  "claude-code": (env) => {
    const path = join(homeDir(env), ".claude", "projects")
    // One folder per place; the transcripts of subagents lie deeper.
    return { path, read: (sinceMs) => readTranscripts(listTranscripts(path, 2), (line) => asDirectory(line.cwd), sinceMs) }
  },
  codex: (env) => {
    const home = env.CODEX_HOME?.trim() || join(homeDir(env), ".codex")
    const path = join(home, "sessions")
    const readDirectory: ReadDirectory = ({ payload }) => {
      const { cwd, source } = (payload ?? {}) as JsonObject
      return typeof source === "object" && source !== null && "subagent" in source ? null : asDirectory(cwd)
    }
    // One folder per year, month and day, and one folder for the archived sessions.
    return { path, read: (sinceMs) => readTranscripts([...listTranscripts(path, 4), ...listTranscripts(join(home, "archived_sessions"), 1)], readDirectory, sinceMs) }
  },
  opencode: (env) => {
    const path = join(xdgDataHome(env), "opencode", "opencode.db")
    // OpenCode 1 and OpenCode 2 each have a table of their own.
    return {
      path,
      read: (sinceMs) => readSessionTables({
        files: [path], tables: ["session", "session_v2"], id: "id", directory: "directory", time: "time_updated", parent: "parent_id",
        toDirectories: (value) => [value],
      }, sinceMs),
    }
  },
  antigravity: (env) => {
    const path = join(homeDir(env), ".gemini")
    // The desktop app, the command line and the IDE each have a folder, and each holds copies of the others.
    const folders = existsSync(path) ? readdirSync(path).filter((name) => name.startsWith("antigravity")) : []
    return {
      path,
      read: (sinceMs) => readSessionTables({
        files: folders.map((name) => join(path, name, "conversation_summaries.db")), tables: ["conversation_summaries"],
        id: "conversation_id", directory: "workspace_uris", time: "last_modified_time", parent: "parent_conversation_id",
        toDirectories: toLocalFolders,
      }, sinceMs),
    }
  },
}

/** Every agent session that was active since a moment, and the session stores that could not be read. */
export async function readAgentSessions(
  env: NodeJS.ProcessEnv,
  sinceMs: number,
): Promise<{ readonly sessions: readonly AgentSession[]; readonly unreadable: readonly UnreadableStore[] }> {
  const sessions: AgentSession[] = []
  const unreadable: UnreadableStore[] = []
  for (const ide of AGENTIC_IDES) {
    const store = SESSION_STORES[ide](env)
    try {
      for await (const session of store.read(sinceMs)) sessions.push(session)
    } catch (error) {
      unreadable.push({ ide, path: store.path, cause: (error as NodeJS.ErrnoException).code ?? UNKNOWN_FORMAT })
    }
  }
  return { sessions, unreadable }
}
