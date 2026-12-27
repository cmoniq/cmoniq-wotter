When `wotter update` fails or is blocked:

- **Upstream failure (`failed` / `skipped-upstream-failed`):** `wotter` intentionally left all targets depending on the failed upstream target untouched. Fix the upstream failure first (never restart downstream services manually while upstream is broken). Because `wotter serve` skips repeating an identical failing desired identity, rerun `wotter update --force <target>` if the fix did not change tracked source files.
- **Single-flight lock (`already running`):** another update run holds `$XDG_STATE_HOME/wotter/update.lock`. Wait for it to finish and rerun `wotter update` — never delete an active lock file.
