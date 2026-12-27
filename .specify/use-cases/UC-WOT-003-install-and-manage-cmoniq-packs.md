---
title: "UC-WOT-003 — Discover, install, update, and manage Cmoniq packs"
sidebar_position: 3
description: "Run wotter (or the cmoniq alias) in zero-config User Mode or over stdio MCP to discover packs, preview and apply verified installs/updates/uninstalls, toggle IDEs/tools, and inspect the Service Cockpit."
draft_state: draft
reviewed_by: Simon
reviewed: 2026-12-27
---

# UC-WOT-003 — Discover, install, update, and manage Cmoniq packs

> **Status:** Open.
>
> **Required by:** [PRQ-WOT-001](../intent/PRQ-WOT-001-local-workstation-builds-plugins-skills-and-services-stay-current.md)

External Cmoniq users run `wotter` (or its `cmoniq` CLI alias) with zero hand-written configuration, or connect an agentic IDE to the 5-tool `wotter mcp` control plane, to match problems to packs (`discover`), preview exact changes (`plan`), apply only verified allowlisted plans (`apply`), keep installed npm packages, IDE slots, and daemons current (`status`, `update`, `serve`), and toggle tools/IDEs (`toggle`).

Covered by `SRQ-WOT-007`, `SRQ-WOT-008`, and `SRQ-WOT-009` in [the system requirements](../system-requirements/wotter.md).
