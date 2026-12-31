---
title: "UC-WOT-001 — Inspect and update local versions on demand"
sidebar_position: 1
description: "Inspect configured targets with wotter status, bring outdated targets up to date with wotter update, and manage wotter setup and health."
draft_state: ai-generated
ai_reason: "Updated from the requirements that the developer approved on 2026-12-27 (draft v1, 1A/2A/3A/4A/5A), not yet reviewed as a page."
---

# UC-WOT-001 — Inspect and update local versions on demand

> **Status:** Implemented.
>
> **Required by:** [PRQ-WOT-001](../intent/PRQ-WOT-001-local-workstation-builds-plugins-skills-and-services-stay-current.md)

The developer runs `wotter status` (optionally with `--versions` to identify a recorded `reqcoon` snapshot and check whether `HEAD` is covered offline-safely, or `--check-updates` for npm packages) to see which configured targets are `current`, `outdated`, `stale`, `deferred`, `failed`, or `unknown`, runs `wotter update` to bring outdated targets up to date in dependency order, and runs `wotter init`, `wotter doctor`, `wotter check`, or `wotter uninstall` to manage `wotter` configuration and health. Local inspection and updates remain available offline.

Covered by `SRQ-WOT-001`, `SRQ-WOT-002`, `SRQ-WOT-004`, `SRQ-WOT-005`, `SRQ-WOT-006`, `SRQ-WOT-010`, and `SRQ-WOT-019` in [the system requirements](../system-requirements/wotter.md). `SRQ-WOT-019` is not built yet.
