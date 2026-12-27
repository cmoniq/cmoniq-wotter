Do not restart managed workstation services (`quotapus`, `squirrelevant`, `taskybara`) with raw `systemctl --user restart` or call `opencode api location.reload` directly. Raw restarts bypass config pre-checks, busy-work deferral, health checks, and loaded-PID build-identity verification.

Run `wotter status` to check drift and `wotter update <target>` to refresh the service safely.
