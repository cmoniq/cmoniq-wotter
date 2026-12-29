/** `wotter projects`: the projects in which agent sessions ran (SRQ-WOT-016). */
import { findProject } from "./find-project.js"
import { readAgentSessions, type AgentSession } from "./read-agent-sessions.js"

/** How far back `wotter projects` looks. */
const SESSION_WINDOW_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

/** One project and the agent sessions that ran in it. */
export interface ProjectActivity {
  readonly path: string
  readonly sessions: number
  /** The day of the last agent session on the clock of this computer, as `YYYY-MM-DD`. */
  readonly lastSession: string
}

function toLocalDay(ms: number): string {
  const date = new Date(ms)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-")
}

/** The projects of the sessions, the one with the latest session first. */
function groupByProject(sessions: readonly AgentSession[], env: NodeJS.ProcessEnv): readonly ProjectActivity[] {
  const activities = new Map<string, { sessions: number; lastActiveMs: number }>()
  for (const { directory, lastActiveMs } of sessions) {
    const path = findProject(directory, env)
    if (path === undefined) continue
    const known = activities.get(path) ?? { sessions: 0, lastActiveMs: 0 }
    activities.set(path, { sessions: known.sessions + 1, lastActiveMs: Math.max(known.lastActiveMs, lastActiveMs) })
  }
  return [...activities]
    .sort(([, left], [, right]) => right.lastActiveMs - left.lastActiveMs)
    .map(([path, activity]) => ({ path, sessions: activity.sessions, lastSession: toLocalDay(activity.lastActiveMs) }))
}

function renderProjectsText(projects: readonly ProjectActivity[]): string {
  if (projects.length === 0) {
    return `No agent session ran in a project in the last ${SESSION_WINDOW_DAYS} days. Ask the developer for the directories of their projects.\n`
  }
  const width = Math.max(...projects.map((project) => String(project.sessions).length))
  const lines = projects.map((project) => `  ${project.lastSession}  ${String(project.sessions).padStart(width)}  ${project.path}`)
  return [`Projects with agent sessions in the last ${SESSION_WINDOW_DAYS} days (last session, number of sessions, directory):`, ...lines, ""].join("\n")
}

/** Execute `wotter projects [--json]`. */
export async function handleProjectsCommand(options: {
  readonly json: boolean
  readonly env: NodeJS.ProcessEnv
  readonly nowMs: number
  readonly out: (text: string) => void
  readonly err: (text: string) => void
}): Promise<number> {
  const { sessions, unreadable } = await readAgentSessions(options.env, options.nowMs - SESSION_WINDOW_DAYS * DAY_MS)
  const projects = groupByProject(sessions, options.env)
  options.out(
    options.json
      ? `${JSON.stringify({ command: "projects", days: SESSION_WINDOW_DAYS, projects, unreadableStores: unreadable }, null, 2)}\n`
      : renderProjectsText(projects),
  )
  for (const { ide, path, cause } of unreadable) {
    options.err(`WARNING: the session store of ${ide} cannot be read (${cause}): ${path}. Its projects can be missing in the list; ask the developer for them.\n`)
  }
  return 0
}
