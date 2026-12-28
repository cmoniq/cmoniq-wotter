`wotter apply`, `wotter toggle`, and `wotter uninstall` mutate installed packages, `cmoniq-tools.json`, and IDE wiring:

- For `wotter apply`, inspect the `wotter plan` steps, preflight blockers, and rollback commands first and pass the exact `--hash <planHash>`.
- After `wotter apply` or `wotter uninstall`, tell the developer every line of `nextSteps`: a missing configuration, a service that keeps its old version, or a service that still runs. A failed `apply` rolls nothing back; show its rollback commands and let the developer decide.
- For `wotter toggle`, verify the target tool and optional `--ide <name>` before flipping global or per-IDE enablement.
- For `wotter uninstall`, preview without `--yes` first and never pass `--purge` unless config/state deletion was explicitly requested.
