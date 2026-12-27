`wotter status` is strictly read-only and never modifies files, plugin slots, or services.

Act on each reported status:
- **`outdated`:** run `wotter update` (or `wotter update <target>...`) so upstream builds, plugin slots, skills, and services converge in dependency order.
- **`failed`:** read the inline failure reason and fix the underlying error before rerunning `wotter update` (pass `--force` if the desired source identity has not changed).
- **`deferred`:** active work is in flight on that service; leave it alone until idle.
