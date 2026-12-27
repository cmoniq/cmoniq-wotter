Do not restart, stop, or reload managed workstation services (`quotapus`, `squirrelevant`, `taskybara`, `rizzstructions`, `reqcoon-ui`, `rizzstructions-ui`, `rattorney-ui`, `tracehound-ui`, `wotter`, `rattorney-tunnel`, `cmoniq-site-preview`, `cmoniq-design-preview`, `opencode`) with raw `systemctl --user` commands or call `opencode api location.reload` directly. Raw service calls bypass config pre-checks, busy-work deferral, health checks, and loaded-PID build-identity verification.

Run `wotter status` to check drift and `wotter update <target>` to refresh the service safely.
