---
title: "UC-WOT-002 — Keep local versions current automatically"
sidebar_position: 2
description: "Run wotter serve in the background and invoke wotter update after branch landing."
draft_state: reviewed
reviewed_by: Simon
reviewed: 2026-12-18
---

# UC-WOT-002 — Keep local versions current automatically

> **Status:** Open.
>
> **Required by:** [PRQ-WOT-001](../intent/PRQ-WOT-001-local-workstation-builds-plugins-skills-and-services-stay-current.md)

Run `wotter serve` as a background user service and invoke `wotter update` after branch landing so every configured target stays current without manual intervention.

Covered by `SRQ-WOT-002`, `SRQ-WOT-003`, and `SRQ-WOT-004` in [the system requirements](../system-requirements/wotter.md).
