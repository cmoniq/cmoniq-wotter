import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { setCmoniqToolUi } from "@cmoniq/cmoniq-config"
import { createLogger } from "@cmoniq/cmoniq-logging"
import { loadConfig } from "../src/config.js"
import type { CommandRunner, ExecResult } from "../src/exec.js"
import type { TargetSnapshot } from "../src/types.js"
import {
  buildAttentionTaskDraft,
  parseCreatedTaskJson,
  resolveTaskProjectForTarget,
} from "../src/ui-create-task.js"
import { startStatusUiServer, UI_BIND_HOST } from "../src/ui-server.js"

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wotter-create-task-test-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.listen(0, UI_BIND_HOST, () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
    srv.once("error", reject)
  })
}

const PKG_ROOT = resolve(import.meta.dirname, "../..")

describe("SRQ-WOT-006: Needs Attention rattorney task creation (POST /api/tasks)", () => {
  it("resolves projects universally from .reqcoon/projects/ manifests and defaults to 'wotter' everywhere else", () => {
    const workspace = makeTempDir()
    const projectsDir = join(workspace, ".reqcoon", "projects")
    mkdirSync(projectsDir, { recursive: true })
    writeFileSync(
      join(projectsDir, "acme-root.json"),
      JSON.stringify({ system: { id: "acme-root", root: "../.." } }),
      "utf8",
    )
    writeFileSync(
      join(projectsDir, "billing.json"),
      JSON.stringify({ system: { id: "billing", root: "../../packages/billing" } }),
      "utf8",
    )
    writeFileSync(
      join(projectsDir, "billing-pro.json"),
      JSON.stringify({ system: { id: "billing-pro", root: "../../packages/billing-pro" } }),
      "utf8",
    )
    writeFileSync(
      join(projectsDir, "docs-site.json"),
      JSON.stringify({ system: { id: "docs-site", root: "../../site" } }),
      "utf8",
    )

    // Path ownership via packageDir beats workspace root
    assert.equal(
      resolveTaskProjectForTarget("custom-web-build", workspace, {
        name: "custom-web-build",
        kind: "package-build",
        packageDir: "site",
        dependsOn: [],
      }),
      "docs-site",
    )
    // Generic manifest id matching (longest id wins)
    assert.equal(resolveTaskProjectForTarget("pkg-billing-pro", workspace), "billing-pro")
    assert.equal(resolveTaskProjectForTarget("mcp-billing", workspace), "billing")
    assert.equal(resolveTaskProjectForTarget("billing-ui", workspace), "billing")
    assert.equal(resolveTaskProjectForTarget("docs-site-preview", workspace), "docs-site")
    // Workspace-root manifest catches generic workspace checks with zero hardcoded names
    assert.equal(resolveTaskProjectForTarget("worktrees-attention", workspace), "acme-root")

    // Any repo without .reqcoon/projects/ AND zero-config User Mode both resolve identically to "wotter"
    const plainRepo = makeTempDir()
    assert.equal(resolveTaskProjectForTarget("pkg-billing", plainRepo), "wotter")
    assert.equal(resolveTaskProjectForTarget("svc-rattorney", null), "wotter")
  })

  it("contains zero hardcoded personal paths or monorepo directories in src/ui-task-draft.ts and src/ui-create-task.ts", () => {
    for (const rel of ["src/ui-task-draft.ts", "src/ui-create-task.ts"]) {
      const src = readFileSync(join(PKG_ROOT, rel), "utf8")
      assert.equal(src.includes("/home/"), false, `${rel} must not hardcode a personal home path`)
      assert.equal(src.includes("08_devOps_projects"), false, `${rel} must invoke rattorney via PATH universally`)
    }
  })

  it("builds a structured investigation, fix, and double-loop evaluation task draft", () => {
    const workspace = makeTempDir()
    const projectsDir = join(workspace, ".reqcoon", "projects")
    mkdirSync(projectsDir, { recursive: true })
    writeFileSync(
      join(projectsDir, "billing.json"),
      JSON.stringify({ system: { id: "billing", root: "../../packages/billing" } }),
      "utf8",
    )

    const target: TargetSnapshot = {
      name: "pkg-billing",
      kind: "package-build",
      status: "outdated",
      desiredIdentity: "abc12345",
      observedIdentity: "def67890",
      reason: "sources changed since build stamp",
      dependsOn: ["pkg-core"],
    }
    const draft = buildAttentionTaskDraft(target, ["mcp-billing", "billing-ui"], workspace)
    assert.equal(draft.project, "billing")
    assert.equal(draft.status, "open")
    assert.equal(draft.title, "Investigate and fix pkg-billing (outdated)")
    assert.deepEqual(draft.tags, ["wotter", "needs-attention", "package-build"])
    assert.deepEqual(draft.verify, ["wotter status pkg-billing reports current"])
    assert.match(draft.body, /`pkg-billing` \(`package-build`\)/)
    assert.match(draft.body, /sources changed since build stamp/)
    assert.match(draft.body, /`mcp-billing`, `billing-ui`/)
    assert.match(draft.body, /Investigate why `pkg-billing` is `outdated`/)
    assert.match(draft.body, /Fix the issue and verify that `wotter status pkg-billing` reports `current`/)
    assert.match(draft.body, /\*\*double-loop fix\*\* is recommended/i)
  })

  it("parses rattorney task create JSON even when wrapped with landmark lines", () => {
    const clean = parseCreatedTaskJson(
      JSON.stringify({ id: "task:123", shortId: "t-abc123", title: "Fix it", project: "wotter", status: "open" }),
    )
    assert.deepEqual(clean, { id: "task:123", shortId: "t-abc123", title: "Fix it", project: "wotter", status: "open" })

    const marked = parseCreatedTaskJson(
      [
        "── rattorney task create ──",
        '{"id":"task:456","shortId":"t-def456","title":"Fix service","project":"wotter","status":"open"}',
        "next: rattorney task show t-def456",
      ].join("\n"),
    )
    assert.deepEqual(marked, {
      id: "task:456",
      shortId: "t-def456",
      title: "Fix service",
      project: "wotter",
      status: "open",
    })

    assert.equal(parseCreatedTaskJson("not json at all"), null)
    assert.equal(parseCreatedTaskJson('{"title":"missing id"}'), null)
  })

  it("handles POST /api/tasks end-to-end with validation, universal rattorney CLI invocation, and error codes (WF-WOT-01)", async () => {
    const dir = makeTempDir()
    const port = await findFreePort()
    const registryPath = join(dir, "cmoniq-tools.json")
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }
    setCmoniqToolUi(registryPath, "rattorney", { uiUrl: "http://127.0.0.1:4175", uiLabel: "Rattorney", uiHealthPath: "/healthz" })
    const registryBefore = readFileSync(registryPath, "utf8")

    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: dir,
        pollIntervalSeconds: 60,
        uiPort: port,
        stateDir: join(dir, "state"),
        targets: [
          {
            name: "gateway-health",
            kind: "health-check",
            uiUrl: "https://gateway.example/",
            uiLabel: "Gateway",
            healthCheck: { url: "https://gateway.example/healthz" },
          },
          { name: "pkg-app", kind: "package-build", packageDir: "." },
        ],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    const recordedCalls: { argv: readonly string[]; cwd?: string }[] = []
    let nextResult: ExecResult = {
      exitCode: 0,
      stdout: JSON.stringify({
        id: "task:2026-12-29-gateway-health",
        shortId: "t-a1b2c3",
        title: "Investigate and fix gateway-health (failed)",
        project: "wotter",
        status: "open",
      }),
      stderr: "",
    }
    const fakeRunner: CommandRunner = {
      run: async (argv, opts) => {
        recordedCalls.push({ argv, cwd: opts?.cwd })
        return nextResult
      },
    }

    const snapshots: readonly TargetSnapshot[] = [
      {
        name: "gateway-health",
        kind: "health-check",
        status: "failed",
        desiredIdentity: "http-200",
        observedIdentity: "http-502",
        reason: "GET https://gateway.example/healthz -> HTTP 502",
        dependsOn: [],
        uiUrl: "https://gateway.example/",
        uiLabel: "Gateway",
      },
      {
        name: "pkg-app",
        kind: "package-build",
        status: "current",
        desiredIdentity: "aaa111",
        observedIdentity: "aaa111",
        reason: "matches stamp",
        dependsOn: [],
      },
    ]

    const logger = createLogger({ name: "wotter-create-task-test", logDir: join(dir, "logs"), console: false })
    const ui = await startStatusUiServer({
      config: loaded.config,
      logger,
      env,
      runner: fakeRunner,
      registerUi: false,
      getSnapshots: async () => snapshots,
    })
    assert.ok(ui)
    try {
      const base = `http://${UI_BIND_HOST}:${port}`

      for (const method of ["GET", "HEAD", "PUT", "DELETE"]) {
        const res = await fetch(`${base}/api/tasks`, { method })
        assert.equal(res.status, 405, `expected 405 for ${method} /api/tasks`)
        assert.equal(res.headers.get("allow"), "POST")
      }

      for (const badBody of ["", "{broken", "[]", "{}"]) {
        const res = await fetch(`${base}/api/tasks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: badBody,
        })
        assert.equal(res.status, 400, `expected 400 for body ${badBody}`)
      }

      const unknownRes = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetName: "no-such-target" }),
      })
      assert.equal(unknownRes.status, 404)

      const currentRes = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetName: "pkg-app" }),
      })
      assert.equal(currentRes.status, 409)
      assert.equal(recordedCalls.length, 0, "refused requests must never spawn rattorney")

      // Non-current target -> 201 + universal `rattorney task create` argv + uiUrl
      const okRes = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetName: "gateway-health" }),
      })
      assert.equal(okRes.status, 201)
      const okJson = (await okRes.json()) as {
        task: { id: string; shortId: string; title: string; project: string; status: string; uiUrl?: string }
      }
      assert.equal(okJson.task.shortId, "t-a1b2c3")
      assert.equal(okJson.task.project, "wotter")
      assert.equal(okJson.task.status, "open")
      assert.equal(okJson.task.uiUrl, "http://127.0.0.1:4175")

      assert.equal(recordedCalls.length, 1)
      const argv = recordedCalls[0].argv
      assert.equal(argv[0], "rattorney")
      assert.equal(argv[1], "task")
      assert.equal(argv[2], "create")
      assert.equal(argv[argv.indexOf("--project") + 1], "wotter")
      assert.equal(argv[argv.indexOf("--status") + 1], "open")
      assert.equal(argv[argv.indexOf("--title") + 1], "Investigate and fix gateway-health (failed)")
      assert.equal(argv[argv.indexOf("--tags") + 1], "wotter,needs-attention,health-check")
      assert.match(argv[argv.indexOf("--body") + 1], /double-loop fix/i)
      assert.equal(argv[argv.indexOf("--verify") + 1], "wotter status gateway-health reports current")

      // Missing rattorney binary -> actionable 502
      nextResult = { exitCode: 1, stdout: "", stderr: "spawn rattorney ENOENT" }
      const missingCliRes = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetName: "gateway-health" }),
      })
      assert.equal(missingCliRes.status, 502)
      assert.match(((await missingCliRes.json()) as { error: string }).error, /@cmoniq\/cmoniq-rattorney/)

      // Non-zero rattorney exit -> 502 with error text
      nextResult = { exitCode: 1, stdout: "", stderr: "project store locked" }
      const errRes = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetName: "gateway-health" }),
      })
      assert.equal(errRes.status, 502)
      assert.match(((await errRes.json()) as { error: string }).error, /project store locked/)

      // Verify cmoniq-tools.json remained completely unmodified throughout all requests
      assert.equal(readFileSync(registryPath, "utf8"), registryBefore)
    } finally {
      await ui.close()
    }
  })

  it("supports an injectable createTask hook for isolated previews without spawning a CLI", async () => {
    const dir = makeTempDir()
    const workspace = join(dir, "workspace")
    const projectsDir = join(workspace, ".reqcoon", "projects")
    mkdirSync(projectsDir, { recursive: true })
    mkdirSync(join(workspace, "packages", "rattorney"), { recursive: true })
    writeFileSync(
      join(projectsDir, "rattorney.json"),
      JSON.stringify({ system: { id: "rattorney", root: "../../packages/rattorney" } }),
      "utf8",
    )
    const port = await findFreePort()
    const cfgPath = join(dir, "config.json")
    writeFileSync(
      cfgPath,
      JSON.stringify({
        repoRoot: workspace,
        pollIntervalSeconds: 60,
        uiPort: port,
        stateDir: join(dir, "state"),
        targets: [{ name: "pkg-rattorney", kind: "package-build", packageDir: "packages/rattorney" }],
      }),
    )
    const loaded = loadConfig(cfgPath)
    assert.equal(loaded.ok, true)
    if (!loaded.ok) return

    let receivedDraftProject = ""
    const logger = createLogger({ name: "wotter-create-task-hook-test", logDir: join(dir, "logs"), console: false })
    const ui = await startStatusUiServer({
      config: loaded.config,
      logger,
      env: { CMONIQ_TOOLS_FILE: join(dir, "missing-tools.json") },
      registerUi: false,
      getSnapshots: async () => [
        {
          name: "pkg-rattorney",
          kind: "package-build",
          status: "outdated",
          desiredIdentity: "abc123",
          observedIdentity: "def456",
          reason: "sources changed",
          dependsOn: [],
        },
      ],
      createTask: async ({ draft }) => {
        receivedDraftProject = draft.project
        return {
          ok: true,
          task: {
            id: "task:preview-1",
            shortId: "t-prev01",
            title: draft.title,
            project: draft.project,
            status: draft.status,
          },
        }
      },
    })
    assert.ok(ui)
    try {
      const res = await fetch(`http://${UI_BIND_HOST}:${port}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetName: "pkg-rattorney" }),
      })
      assert.equal(res.status, 201)
      const json = (await res.json()) as { task: { shortId: string; project: string } }
      assert.equal(json.task.shortId, "t-prev01")
      assert.equal(receivedDraftProject, "rattorney")
    } finally {
      await ui.close()
    }
  })
})
