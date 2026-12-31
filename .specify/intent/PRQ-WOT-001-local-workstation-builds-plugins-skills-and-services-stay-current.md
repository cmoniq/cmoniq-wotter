---
title: "PRQ-WOT-001 — Local workstation builds, plugins, skills, and services stay current"
sidebar_position: 1
description: "wotter keeps managed local DevOps package builds, npm-published Cmoniq CLI packs, IDE plugin slots, compiled skills and rizzplays, and running services aligned with the desired version across Workstation Mode and zero-config User Mode."
draft_state: ai-generated
ai_reason: "Updated from the requirements that the developer approved on 2026-12-27 (draft v1, 1A/2A/3A/4A/5A), not yet reviewed as a page."
---

# PRQ-WOT-001 — Local workstation builds, plugins, skills, and services stay current

> **Vision:** [VIS-WOT-001](../vision/VIS-WOT-001-local-workstation-artifacts-and-services-run-the-desired-version.md)

## Statement

All managed local DevOps package builds, npm-published Cmoniq CLI packs, IDE plugin slots, compiled skills and rizzplays, and running services stay aligned with the desired version across Workstation Mode and zero-config User Mode, without silent drift, unapproved edits to user IDE settings files, or manual refresh scripts.

## Rationale

When repository sources land on `main`, local files change, or new npm Cmoniq releases ship, compiled `dist/` outputs, installed npm CLIs, IDE hook slots and plugin caches, compiled skills and rizzplays, and long-lived background services silently diverge. Consolidating inspection, dependency-ordered updates, safe busy deferral, read-only health and MCP-server monitoring, and explicit plan-and-apply pack management into `wotter` replaces scattered shell scripts and ad-hoc manual setup across both workstation repositories and external developer machines.

## Scope

**In scope:**
- Inspecting desired versus observed identities across configured Workstation Mode targets and zero-config User Mode targets without mutating disk or services.
- Updating outdated targets in dependency order under a cross-platform single-flight lock while deferring busy services safely.
- Monitoring remote or local health probes and IDE-owned stdio MCP servers read-only without blocking local updates.
- Running periodic background updates alongside a strictly read-only loopback Service Cockpit Web UI, and invoking updates after branch landing.
- Discovering, planning, applying, toggling, and uninstalling allowlisted npm-published Cmoniq packs via CLI (`wotter` / `cmoniq`) and a strict 5-tool stdio MCP control plane (`wotter mcp`), plus managing `wotter` self-lifecycle (`init`, `doctor`, `uninstall`).

**Not in scope:**
- Publishing npm releases.
- Unapproved or silent edits to user IDE settings files (opt-in `--wire-mcp` and `--approve-settings` steps require explicit plan approval; `wotter` never overwrites user IDE settings during slot sync or additive init).
- Stopping, restarting, or proxying tool-specific IDE-owned MCP servers (`rattorney`, `rizzstructions`, `reqcoon`).
- Orchestrating coding-agent task execution.

## Success evidence

- After a branch lands on `main` or a Cmoniq pack plan applies, `wotter status` reports all managed local targets `current` (or explicitly `deferred` with wait timestamp and blockers while active work runs) with zero manual restart scripts and zero unapproved modifications to user IDE settings files.
- `wotter doctor` and `wotter check` surface configuration, registry, skill, or target drift loudly with an actionable way out before mutating disk.

See [UC-WOT-001](../use-cases/UC-WOT-001-inspect-and-update-local-versions-on-demand.md), [UC-WOT-002](../use-cases/UC-WOT-002-keep-local-versions-current-automatically.md), and [UC-WOT-003](../use-cases/UC-WOT-003-install-and-manage-cmoniq-packs.md).
