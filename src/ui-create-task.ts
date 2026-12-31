import type { IncomingMessage, ServerResponse } from "node:http"
import { cmoniqToolsPath, readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import type { Logger } from "@cmoniq/cmoniq-logging"
import { defaultCommandRunner, type CommandRunner } from "./exec.js"
import type { TargetSnapshot, WotterTarget } from "./types.js"
import {
  buildAttentionTaskDraft,
  DEFAULT_TASK_STATUS,
  resolveTaskProjectForTarget,
  type AttentionTaskDraft,
} from "./ui-task-draft.js"

export { buildAttentionTaskDraft, resolveTaskProjectForTarget, type AttentionTaskDraft }

const MAX_TASK_REQUEST_BODY_BYTES = 8 * 1024
const RATTORNEY_CREATE_TIMEOUT_MS = 15_000

/** Created rattorney task summary returned by `POST /api/tasks`. */
export interface CreatedAttentionTask {
  readonly id: string
  readonly shortId: string
  readonly title: string
  readonly project: string
  readonly status: string
  readonly uiUrl?: string
}

/** Outcome of creating a rattorney task for a Needs Attention target. */
export type CreateAttentionTaskResult =
  | { readonly ok: true; readonly task: CreatedAttentionTask }
  | { readonly ok: false; readonly statusCode: number; readonly error: string }

/** Injectable task-creation hook for tests and live preview servers. */
export type AttentionTaskCreator = (input: {
  readonly target: TargetSnapshot
  readonly blocks: readonly string[]
  readonly draft: AttentionTaskDraft
}) => Promise<CreateAttentionTaskResult>

function resolveRattorneyUiUrl(env: NodeJS.ProcessEnv, prettyBaseUrl?: string | null): string | undefined {
  if (prettyBaseUrl) {
    try {
      const parsed = new URL(prettyBaseUrl)
      const portSuffix = parsed.port ? `:${parsed.port}` : ""
      return `${parsed.protocol}//rattorney.localhost${portSuffix}/`
    } catch {
      // fall through to registry lookup
    }
  }
  try {
    const entry = readCmoniqToolsRegistry(cmoniqToolsPath(env)).tools["rattorney"]
    if (entry && typeof entry.uiUrl === "string" && entry.uiUrl.length > 0) return entry.uiUrl
  } catch {
    // non-fatal: task was still created even if registry lookup fails
  }
  return undefined
}

/** Extract the created task summary JSON object from `rattorney task create` stdout (tolerating landmark lines). */
export function parseCreatedTaskJson(stdout: string): Omit<CreatedAttentionTask, "uiUrl"> | null {
  const candidates: string[] = [stdout.trim()]
  const firstBrace = stdout.indexOf("{")
  const lastBrace = stdout.lastIndexOf("}")
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(stdout.slice(firstBrace, lastBrace + 1))
  }
  for (const raw of candidates) {
    if (raw.length === 0) continue
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (typeof parsed.id !== "string" || parsed.id.length === 0) continue
      const shortId = typeof parsed.shortId === "string" && parsed.shortId.length > 0 ? parsed.shortId : parsed.id
      const title = typeof parsed.title === "string" ? parsed.title : ""
      const project = typeof parsed.project === "string" ? parsed.project : ""
      const status = typeof parsed.status === "string" ? parsed.status : DEFAULT_TASK_STATUS
      return { id: parsed.id, shortId, title, project, status }
    } catch {
      // try next slice candidate
    }
  }
  return null
}

/** Spawn `rattorney task create` via shell-free CommandRunner and return the created task summary. */
export async function createRattorneyTaskForTarget(
  draft: AttentionTaskDraft,
  options: {
    readonly repoRoot?: string | null
    readonly env: NodeJS.ProcessEnv
    readonly runner?: CommandRunner
    readonly prettyBaseUrl?: string | null
  },
): Promise<CreateAttentionTaskResult> {
  const runner = options.runner ?? defaultCommandRunner
  const argv: string[] = [
    "rattorney",
    "task",
    "create",
    "--project",
    draft.project,
    "--status",
    draft.status,
    "--title",
    draft.title,
    "--tags",
    draft.tags.join(","),
    "--body",
    draft.body,
  ]
  for (const check of draft.verify) argv.push("--verify", check)

  let result
  try {
    connectTo("rattorney", "cli")
    result = await runner.run(argv, {
      ...(options.repoRoot ? { cwd: options.repoRoot } : {}),
      env: options.env,
      timeoutMs: RATTORNEY_CREATE_TIMEOUT_MS,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, statusCode: 502, error: `Could not run rattorney task create: ${msg}` }
  }
  if (result.exitCode !== 0) {
    const detail = (result.stderr || result.stdout || `exit code ${result.exitCode}`).trim()
    if (/ENOENT|not recognized|not found/i.test(detail)) {
      return {
        ok: false,
        statusCode: 502,
        error: "rattorney CLI not found on PATH. Install @cmoniq/cmoniq-rattorney to create tasks from wotter.",
      }
    }
    return { ok: false, statusCode: 502, error: `rattorney task create failed: ${detail}` }
  }
  const parsed = parseCreatedTaskJson(result.stdout)
  if (!parsed) {
    return { ok: false, statusCode: 502, error: "rattorney task create succeeded but returned unparseable JSON." }
  }
  const uiUrl = resolveRattorneyUiUrl(options.env, options.prettyBaseUrl)
  return {
    ok: true,
    task: {
      ...parsed,
      ...(uiUrl ? { uiUrl } : {}),
    },
  }
}

function readJsonRequestBody(
  req: IncomingMessage,
): Promise<{ readonly ok: true; readonly body: Record<string, unknown> } | { readonly ok: false; readonly statusCode: number; readonly error: string }> {
  return new Promise((resolveBody) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let done = false
    const finish = (
      outcome: { readonly ok: true; readonly body: Record<string, unknown> } | { readonly ok: false; readonly statusCode: number; readonly error: string },
    ) => {
      if (done) return
      done = true
      resolveBody(outcome)
    }
    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length
      if (totalBytes > MAX_TASK_REQUEST_BODY_BYTES) {
        finish({ ok: false, statusCode: 413, error: "Request body too large." })
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("error", (err) => finish({ ok: false, statusCode: 400, error: err.message }))
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim()
      if (raw.length === 0) {
        finish({ ok: false, statusCode: 400, error: "Request body must be a JSON object with targetName." })
        return
      }
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          finish({ ok: false, statusCode: 400, error: "Request body must be a JSON object." })
          return
        }
        finish({ ok: true, body: parsed as Record<string, unknown> })
      } catch {
        finish({ ok: false, statusCode: 400, error: "Invalid JSON request body." })
      }
    })
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  })
  res.end(JSON.stringify(payload))
}

/** Handle `POST /api/tasks` on wotter's loopback status UI to create a rattorney investigation task. */
export async function handleCreateTaskRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: {
    readonly repoRoot?: string | null
    readonly targets?: readonly WotterTarget[]
    readonly env: NodeJS.ProcessEnv
    readonly logger: Logger
    readonly runner?: CommandRunner
    readonly prettyBaseUrl?: string | null
    readonly getSnapshots: (forceRefresh: boolean) => Promise<{ readonly targets: readonly TargetSnapshot[] }>
    readonly createTask?: AttentionTaskCreator
  },
): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" })
    return
  }
  const parsedBody = await readJsonRequestBody(req)
  if (!parsedBody.ok) {
    sendJson(res, parsedBody.statusCode, { error: parsedBody.error })
    return
  }
  const rawName = parsedBody.body.targetName
  const targetName = typeof rawName === "string" ? rawName.trim() : ""
  if (targetName.length === 0) {
    sendJson(res, 400, { error: "Missing required string field: targetName." })
    return
  }

  let snapshots: readonly TargetSnapshot[]
  try {
    snapshots = (await deps.getSnapshots(false)).targets
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) })
    return
  }
  const target = snapshots.find((t) => t.name === targetName)
  if (!target) {
    sendJson(res, 404, { error: `Unknown target "${targetName}".` })
    return
  }
  if (target.status === "current") {
    sendJson(res, 409, { error: `Target "${targetName}" is already current and does not need a triage task.` })
    return
  }

  const blocks = snapshots
    .filter((t) => Array.isArray(t.dependsOn) && t.dependsOn.includes(target.name))
    .map((t) => t.name)
    .sort()
  const targetConfig = deps.targets?.find((t) => t.name === target.name)
  const draft = buildAttentionTaskDraft(target, blocks, deps.repoRoot, targetConfig)
  const outcome = deps.createTask
    ? await deps.createTask({ target, blocks, draft })
    : await createRattorneyTaskForTarget(draft, {
        repoRoot: deps.repoRoot,
        env: deps.env,
        runner: deps.runner,
        prettyBaseUrl: deps.prettyBaseUrl,
      })

  if (!outcome.ok) {
    deps.logger.warn("wotter UI failed to create rattorney task for target", {
      event: "wotter.ui.task_create_failed",
      target: target.name,
      error: outcome.error,
    })
    sendJson(res, outcome.statusCode, { error: outcome.error })
    return
  }

  deps.logger.info("wotter UI created rattorney task for target", {
    event: "wotter.ui.task_created",
    target: target.name,
    taskId: outcome.task.id,
    project: outcome.task.project,
  })
  sendJson(res, 201, { task: outcome.task })
}
