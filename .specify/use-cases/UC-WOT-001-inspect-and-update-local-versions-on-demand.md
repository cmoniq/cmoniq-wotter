---
title: "UC-WOT-001 — Inspect and update local versions on demand"
sidebar_position: 1
description: "Inspect configured targets with wotter status and bring outdated targets up to date with wotter update."
draft_state: reviewed
reviewed_by: Simon
reviewed: 2026-12-18
---

# UC-WOT-001 — Inspect and update local versions on demand

> **Status:** Open.
>
> **Required by:** [PRQ-WOT-001](../intent/PRQ-WOT-001-local-workstation-builds-plugins-skills-and-services-stay-current.md)

Use `wotter status --versions` to identify a recorded reqcoon snapshot and check whether it covers HEAD. Local inspection and updates remain available offline.

Run `wotter status` to see which configured targets are current, outdated, deferred, or failed, and run `wotter update` to bring outdated targets up to date in dependency order.

Covered by `SRQ-WOT-001`, `SRQ-WOT-002`, and `SRQ-WOT-004` in [the system requirements](../system-requirements/wotter.md).
