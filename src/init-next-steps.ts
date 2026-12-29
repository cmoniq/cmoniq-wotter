/** What the `init` of a Cmoniq tool leaves to do, as lines for the result of `wotter apply` (SRQ-WOT-014, SRQ-WOT-015). */
import { findProject } from "./find-project.js"

/** One entry of the field `nextSteps` in the JSON output of `init`. */
export interface InitNextStep {
  readonly command: string
  /** `project`: the step has to be done once in each project. */
  readonly scope?: string
}

/** The entries of the field `nextSteps`; none for a tool that is older than the field. */
export function readInitNextSteps(stdout: string): readonly InitNextStep[] {
  try {
    return (JSON.parse(stdout) as { readonly nextSteps?: readonly InitNextStep[] }).nextSteps ?? []
  } catch {
    return []
  }
}

/** One line per thing to do. Only the current project is named, because a path can hold the name of a customer. */
export function describeInitNextSteps(steps: readonly InitNextStep[], cwd: string, env: NodeJS.ProcessEnv): readonly string[] {
  const project = findProject(cwd, env)
  return steps.flatMap(({ command, scope }) => {
    if (scope !== "project") return [command]
    const listOthers =
      `${project ? "For all other projects" : "For each project"}, ask the developer first, then run: wotter projects ` +
      `(it prints the paths of their projects; run "${command} <dir>" for each one they choose)`
    return project ? [`For the project of the current directory, run now: ${command} '${project.replace(/'/g, "'\\''")}'`, listOthers] : [listOthers]
  })
}
