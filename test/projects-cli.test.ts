/** `wotter projects` lists where agent sessions ran, and takes nothing else from the session stores (SRQ-WOT-016, SRQ-WOT-017). */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, it } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath, pathToFileURL } from "node:url"

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url))
const DAY_MS = 24 * 60 * 60 * 1000
/** Stands in every place of a session store that holds words of the developer, the agent or a customer. */
const MARKED_TEXT = "marked-words-of-a-customer"

const homes: string[] = []
after(() => { for (const home of homes) rmSync(home, { recursive: true, force: true }) })

function makeHome(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "wotter-projects-")))
  homes.push(home)
  return home
}

function makeProject(home: string, name: string): string {
  const dir = join(home, name)
  mkdirSync(join(dir, ".git"), { recursive: true })
  return dir
}

const daysAgo = (days: number): number => Date.now() - days * DAY_MS
const toDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

function writeTranscript(path: string, lines: readonly object[], timeMs: number): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`)
  utimesSync(path, timeMs / 1000, timeMs / 1000)
}

function writeClaudeSession(home: string, name: string, cwd: string, timeMs: number): void {
  writeTranscript(join(home, ".claude", "projects", "one-place", name), [
    { type: "summary", summary: MARKED_TEXT },
    { type: "user", cwd, message: { content: MARKED_TEXT } },
    { type: "user", cwd: `${cwd}/${MARKED_TEXT}`, message: { content: MARKED_TEXT } },
  ], timeMs)
}

function writeCodexSession(path: string, cwd: string, source: unknown, timeMs: number): void {
  writeTranscript(path, [
    { type: "session_meta", payload: { cwd, source, base_instructions: MARKED_TEXT } },
    { type: "response_item", payload: { content: MARKED_TEXT } },
  ], timeMs)
}

/** The database of OpenCode, in the mode in which a running OpenCode keeps it; the caller closes it. */
function openOpenCodeStore(home: string, dataHome = join(home, ".local", "share")): DatabaseSync {
  const file = join(dataHome, "opencode", "opencode.db")
  mkdirSync(dirname(file), { recursive: true })
  const database = new DatabaseSync(file)
  database.exec("PRAGMA journal_mode = WAL")
  for (const table of ["session", "session_v2"]) {
    database.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER)`)
  }
  return database
}

function addOpenCodeSession(database: DatabaseSync, table: string, id: string, directory: string, timeMs: number, parent: string | null = null): void {
  database.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, ?, ?)`).run(id, parent, directory, MARKED_TEXT, timeMs)
}

/** One of the folders of Antigravity, closed again. Its times have nine digits below the second. */
function writeAntigravityStore(home: string, folder: string, rows: readonly { id: string; uris: string; timeMs: number; parent?: string }[]): string {
  const file = join(home, ".gemini", folder, "conversation_summaries.db")
  mkdirSync(dirname(file), { recursive: true })
  const database = new DatabaseSync(file)
  database.exec("PRAGMA journal_mode = WAL")
  database.exec("CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT)")
  for (const { id, uris, timeMs, parent } of rows) {
    const time = `${new Date(timeMs).toISOString().replace("T", " ").replace("Z", "")}456789+00:00`
    database.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)").run(id, MARKED_TEXT, uris, time, parent ?? "")
  }
  database.close()
  return file
}

const toUris = (...directories: string[]): string => JSON.stringify(directories.map((directory) => pathToFileURL(directory).href))

/** Every file below a folder with its size and its time, except the file in which SQLite counts the readers of an open database. */
function listFiles(folder: string): Map<string, string> {
  return new Map(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.endsWith(".db-shm"))
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [path, `${statSync(path).size} ${statSync(path).mtimeMs}`]),
  )
}

interface ProjectsResult {
  readonly projects: readonly { readonly path: string; readonly sessions: number; readonly lastSession: string }[]
  readonly unreadableStores: readonly { readonly ide: string; readonly path: string; readonly cause: string }[]
}

/** Run the real command with a home of its own. */
function runProjects(home: string, args: readonly string[] = [], extraEnv: NodeJS.ProcessEnv = {}): { stdout: string; stderr: string; status: number | null } {
  return spawnSync(process.execPath, [CLI, "projects", ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TZ: "UTC", ...extraEnv },
  })
}

const parseResult = (stdout: string): ProjectsResult => JSON.parse(stdout) as ProjectsResult

describe("wotter projects (WF-WOT-06)", () => {
  it("counts the sessions of every agentic IDE per project and passes on nothing but directories and times", () => {
    const home = makeHome()
    const [shop, app, notes] = ["shop", "app", "notes"].map((name) => makeProject(home, name))
    writeClaudeSession(home, "a.jsonl", shop, daysAgo(10))
    writeClaudeSession(home, join("a", "subagents", "b.jsonl"), shop, daysAgo(1))
    writeCodexSession(join(home, ".codex", "sessions", "2026", "12", "01", "a.jsonl"), join(shop, "packages"), "cli", daysAgo(9))
    writeCodexSession(join(home, ".codex", "sessions", "2026", "12", "01", "b.jsonl"), shop, { subagent: "review" }, daysAgo(1))
    writeCodexSession(join(home, ".codex", "archived_sessions", "c.jsonl"), notes, "vscode", daysAgo(20))
    writeAntigravityStore(home, "antigravity", [
      { id: "one", uris: toUris(app, notes), timeMs: daysAgo(30) },
      { id: "two", uris: toUris(app), timeMs: daysAgo(2), parent: "one" },
    ])
    writeAntigravityStore(home, "antigravity-cli", [{ id: "one", uris: toUris(app, notes), timeMs: daysAgo(25) }])
    const openCode = openOpenCodeStore(home)
    try {
      addOpenCodeSession(openCode, "session", "ses_1", app, daysAgo(40))
      addOpenCodeSession(openCode, "session_v2", "ses_1", app, daysAgo(40))
      addOpenCodeSession(openCode, "session_v2", "ses_2", app, daysAgo(5))
      addOpenCodeSession(openCode, "session_v2", "ses_3", app, daysAgo(1), "ses_2")
      const before = listFiles(home)

      const json = runProjects(home, ["--json"])
      assert.equal(json.status, 0, json.stderr)
      assert.deepEqual(parseResult(json.stdout).unreadableStores, [])
      assert.deepEqual(parseResult(json.stdout).projects, [
        { path: app, sessions: 3, lastSession: toDay(daysAgo(5)) },
        { path: shop, sessions: 2, lastSession: toDay(daysAgo(9)) },
        { path: notes, sessions: 2, lastSession: toDay(daysAgo(20)) },
      ])

      const text = runProjects(home)
      assert.equal(text.status, 0, text.stderr)
      assert.ok(text.stdout.includes(`${toDay(daysAgo(5))}  3  ${app}\n`), text.stdout)

      const after = listFiles(home)
      for (const [path, state] of before) assert.equal(after.get(path), state, `${path} was changed`)
      const written = [...after.keys()].filter((path) => !before.has(path))
      assert.deepEqual(written.filter((path) => /\.(claude|codex|gemini)|opencode/.test(path)), [], "a session store got a new file")
      for (const output of [json.stdout, json.stderr, text.stdout, text.stderr, ...written.map((path) => `${path}\n${readFileSync(path, "utf8")}`)]) {
        assert.ok(!output.includes(MARKED_TEXT), output)
      }
    } finally {
      openCode.close()
    }
  })

  it("looks back 90 days and leaves out what is no project", () => {
    const home = makeHome()
    const [recent, old] = ["recent", "old"].map((name) => makeProject(home, name))
    writeClaudeSession(home, "a.jsonl", recent, daysAgo(89.9))
    writeClaudeSession(home, "b.jsonl", old, daysAgo(90.1))
    writeClaudeSession(home, "c.jsonl", home, daysAgo(1))
    writeClaudeSession(home, "d.jsonl", join(home, "removed"), daysAgo(1))
    assert.deepEqual(parseResult(runProjects(home, ["--json"]).stdout).projects.map(({ path }) => path), [recent])
  })

  it("follows CODEX_HOME and XDG_DATA_HOME", () => {
    const home = makeHome()
    const [first, second] = ["first", "second"].map((name) => makeProject(home, name))
    const env = { CODEX_HOME: join(home, "moved-codex"), XDG_DATA_HOME: join(home, "moved-data") }
    writeCodexSession(join(env.CODEX_HOME, "sessions", "2026", "12", "01", "a.jsonl"), first, "cli", daysAgo(1))
    const openCode = openOpenCodeStore(home, env.XDG_DATA_HOME)
    addOpenCodeSession(openCode, "session_v2", "ses_1", second, daysAgo(2))
    openCode.close()
    assert.deepEqual(parseResult(runProjects(home, ["--json"], env).stdout).projects.map(({ path }) => path), [first, second])
  })

  it("names a store that it cannot read without quoting it, and still lists the others", () => {
    const home = makeHome()
    const shop = makeProject(home, "shop")
    writeClaudeSession(home, "a.jsonl", shop, daysAgo(3))
    writeAntigravityStore(home, "antigravity", [{ id: "one", uris: MARKED_TEXT, timeMs: daysAgo(1) }])
    const openCodeFile = join(home, ".local", "share", "opencode", "opencode.db")
    mkdirSync(dirname(openCodeFile), { recursive: true })
    writeFileSync(openCodeFile, MARKED_TEXT.repeat(100))

    const { stdout, stderr, status } = runProjects(home, ["--json"])
    assert.equal(status, 0, stderr)
    const result = parseResult(stdout)
    assert.deepEqual(result.projects.map(({ path }) => path), [shop])
    assert.deepEqual(result.unreadableStores.map(({ ide }) => ide).sort(), ["antigravity", "opencode"])
    for (const { ide, path } of result.unreadableStores) {
      assert.match(stderr, new RegExp(`WARNING: the session store of ${ide} cannot be read`))
      assert.ok(stderr.includes(path), stderr)
    }
    assert.ok(!`${stdout}${stderr}`.includes(MARKED_TEXT), `${stdout}${stderr}`)
  })

  it("says what to do on a computer without a session", () => {
    const { stdout, status } = runProjects(makeHome())
    assert.equal(status, 0)
    assert.equal(stdout, "No agent session ran in a project in the last 90 days. Ask the developer for the directories of their projects.\n")
  })

  it("refuses an argument that it does not know", () => {
    assert.notEqual(runProjects(makeHome(), ["--days", "10"]).status, 0)
  })
})
