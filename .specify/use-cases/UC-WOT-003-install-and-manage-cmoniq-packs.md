---
title: "UC-WOT-003 — Discover, install, update, and manage Cmoniq packs"
sidebar_position: 3
description: "Run wotter (or the cmoniq alias) in zero-config User Mode or over stdio MCP to discover packs, preview and apply verified installs/updates/uninstalls, toggle IDEs/tools, inspect the Service Cockpit, and manage wotter setup."
draft_state: ai-generated
ai_reason: "Updated from the requirements that the developer approved on 2026-12-27 (draft v1, 1A/2A/3A/4A/5A), not yet reviewed as a page."
---

# UC-WOT-003 — Discover, install, update, and manage Cmoniq packs

> **Status:** Implemented.
>
> **Required by:** [PRQ-WOT-001](../intent/PRQ-WOT-001-local-workstation-builds-plugins-skills-and-services-stay-current.md)

The developer runs `wotter` (or the `cmoniq` CLI alias) in zero-config User Mode, or connects an agentic IDE to the 5-tool `wotter mcp` control plane, to match problems to allowlisted free Cmoniq packs (`discover`), preview verified plans (`plan`), apply only approved unexpired plans (`apply`), keep installed npm packages, IDE slots, skills, and daemons current (`status`, `update`, `serve`), toggle tools or IDEs atomically (`toggle`), and manage `wotter` setup and diagnostics (`init`, `doctor`, `uninstall`).

Covered by `SRQ-WOT-007`, `SRQ-WOT-008`, `SRQ-WOT-009`, `SRQ-WOT-010`, and `SRQ-WOT-021` in [the system requirements](../system-requirements/wotter.md). `SRQ-WOT-021` is not built yet.
