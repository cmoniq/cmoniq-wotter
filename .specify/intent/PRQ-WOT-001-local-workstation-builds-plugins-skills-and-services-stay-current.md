---
title: "PRQ-WOT-001 — Local workstation builds, plugins, skills, and services stay current"
sidebar_position: 1
description: "wotter keeps local DevOps package builds, IDE plugin slots, compiled skills and rizzplays, and running services on the workstation running the latest built version from the repository."
draft_state: reviewed
reviewed_by: Simon
reviewed: 2026-12-18
---

# PRQ-WOT-001 — Local workstation builds, plugins, skills, and services stay current

> **Vision:** [VIS-WOT-001](../vision/VIS-WOT-001-local-workstation-artifacts-and-services-run-the-desired-version.md)

## Statement

All local DevOps package builds, IDE plugin slots, compiled skills and rizzplays, and running services on the workstation run the latest built version from the repository without silent drift or manual refresh scripts.

## Rationale

When source files land on `main` or change locally, built `dist/` outputs, installed IDE hook slots, compiled skills and rizzplays, and long-lived background services can silently diverge from the repository. Consolidating detection and updates into one small tool replaces scattered shell and post-landing refresh scripts.

## Scope

**In scope:** inspecting desired versus observed identities across configured targets, updating outdated targets in dependency order under a single-flight lock, deferring busy services safely, running periodic background updates via a user systemd service, and invoking updates after branch landing.

**Not in scope:** publishing npm releases, editing user IDE settings files, or orchestrating coding-agent task execution.

See [UC-WOT-001](../use-cases/UC-WOT-001-inspect-and-update-local-versions-on-demand.md) and [UC-WOT-002](../use-cases/UC-WOT-002-keep-local-versions-current-automatically.md).
