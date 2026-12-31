---
title: "UC-WOT-002 — Keep local versions current automatically"
sidebar_position: 2
description: "Run wotter serve in the background with the read-only Service Cockpit UI and invoke wotter update after branch landing."
draft_state: ai-generated
ai_reason: "Updated from the requirements that the developer approved on 2026-12-27 (draft v1, 1A/2A/3A/4A/5A), not yet reviewed as a page."
---

# UC-WOT-002 — Keep local versions current automatically

> **Status:** Implemented.
>
> **Required by:** [PRQ-WOT-001](../intent/PRQ-WOT-001-local-workstation-builds-plugins-skills-and-services-stay-current.md)

The developer runs `wotter serve` as a background user service with a strictly read-only loopback Service Cockpit Web UI and invokes `wotter update` after branch landing so every configured target stays current without manual intervention while busy services defer safely and health probes report degradation without blocking local updates.

Covered by `SRQ-WOT-002`, `SRQ-WOT-003`, `SRQ-WOT-004`, `SRQ-WOT-005`, `SRQ-WOT-006`, and `SRQ-WOT-020` in [the system requirements](../system-requirements/wotter.md). `SRQ-WOT-020` is not built yet.
