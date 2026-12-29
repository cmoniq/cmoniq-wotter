/** The project that a directory belongs to (SRQ-WOT-015, SRQ-WOT-016). */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, describe, it } from "node:test"
import { findProject } from "../src/find-project.js"

const machine = realpathSync(mkdtempSync(join(tmpdir(), "wotter-find-project-")))
after(() => rmSync(machine, { recursive: true, force: true }))
const home = join(machine, "home")
const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home }

/** Create a directory with one file below the home directory. */
function makeFolder(...parts: string[]): string {
  const dir = join(home, ...parts)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "file.txt"), "text\n")
  return dir
}

/** Run git without the settings, hooks and variables of the developer. */
function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test-author", "-c", "protocol.file.allow=always", ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: machine, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(machine, "no-git-config") },
    stdio: "pipe",
  })
}

function makeRepository(...parts: string[]): string {
  const dir = makeFolder(...parts)
  git(dir, "init", "--quiet")
  git(dir, "add", ".")
  git(dir, "commit", "--quiet", "-m", "first")
  return dir
}

describe("the project of a directory", () => {
  it("is the root of the repository that contains the directory", () => {
    const repository = makeRepository("work", "shop")
    assert.equal(findProject(repository, env), repository)
    assert.equal(findProject(makeFolder("work", "shop", "packages", "cart"), env), repository)
  })

  it("is the main repository for a linked worktree, wherever the worktree lies, also after its removal from inside the repository", () => {
    const repository = makeRepository("work", "app")
    const inside = join(repository, ".worktrees", "one")
    const outside = join(home, "elsewhere", "two")
    git(repository, "worktree", "add", "--quiet", "-b", "one", inside)
    git(repository, "worktree", "add", "--quiet", "-b", "two", outside)
    assert.equal(findProject(inside, env), repository)
    assert.equal(findProject(outside, env), repository)
    git(repository, "worktree", "remove", inside)
    assert.equal(findProject(inside, env), repository)
  })

  it("is the submodule itself for a submodule", () => {
    const library = makeRepository("work", "library")
    const product = makeRepository("work", "product")
    git(product, "submodule", "--quiet", "add", library, "vendored")
    assert.equal(findProject(join(product, "vendored"), env), join(product, "vendored"))
  })

  it("is the worktree itself when the main repository is bare", () => {
    const source = makeRepository("work", "source")
    const bare = join(home, "bare", "store.git")
    mkdirSync(dirname(bare), { recursive: true })
    git(home, "clone", "--quiet", "--bare", source, bare)
    const checkout = join(home, "bare", "checkout")
    git(bare, "worktree", "add", "--quiet", "-b", "side", checkout)
    assert.equal(findProject(checkout, env), checkout)
  })

  it("is the directory itself without a repository", () => {
    const notes = makeFolder("notes")
    assert.equal(findProject(notes, env), notes)
    const empty = join(home, "new-idea")
    mkdirSync(empty)
    assert.equal(findProject(empty, env), empty)
  })

  it("stays below a home directory that is a repository of dotfiles", () => {
    const dotfiles = join(machine, "dotfiles-home")
    mkdirSync(join(dotfiles, "letters"), { recursive: true })
    writeFileSync(join(dotfiles, "letters", "file.txt"), "text\n")
    git(dotfiles, "init", "--quiet")
    const own = { HOME: dotfiles, USERPROFILE: dotfiles }
    assert.equal(findProject(join(dotfiles, "letters"), own), join(dotfiles, "letters"))
    assert.equal(findProject(dotfiles, own), undefined)
  })
})

describe("a directory that is no project", () => {
  it("is the home directory, a directory above it, a temporary directory, a removed directory or a relative path", () => {
    const temporary = join(machine, "scratch")
    mkdirSync(temporary)
    writeFileSync(join(temporary, "file.txt"), "text\n")
    for (const directory of [home, machine, temporary, join(home, "removed"), "relative/path", ""]) {
      assert.equal(findProject(directory, env), undefined, `"${directory}"`)
    }
  })

  it("is a folder that only holds projects, up to two levels below; a file of its own makes it a project", () => {
    makeRepository("clients", "first")
    makeRepository("sorted", "by-year", "second")
    assert.equal(findProject(join(home, "clients"), env), undefined)
    assert.equal(findProject(join(home, "sorted"), env), undefined)
    writeFileSync(join(home, "clients", "plan.md"), "text\n")
    assert.equal(findProject(join(home, "clients"), env), join(home, "clients"))
  })
})
