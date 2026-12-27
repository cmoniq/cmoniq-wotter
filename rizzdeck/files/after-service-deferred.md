A `deferred` service reported active work in progress (for example in-flight batch tasks or open interactive prompts). `wotter` recorded the service in `pending-refresh.json` and skipped restarting it.

Do not force-restart the service manually with `systemctl --user restart` while active work is running — `wotter serve` or the service's own idle drain will apply the restart safely once work finishes.
