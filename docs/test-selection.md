# Cardea test selection (PANT-4662)

Measure three single-area PRs against their merge bases with two workers. Target under
120 seconds of tests each. Keep the four Vitest projects intact. Use Vitest's changed
graph for application code and explicit paths for subprocess and browser coverage
that imports alone cannot describe. Check direct test edits and mixed diffs too.

Pantheon's impacted gate skips release-only entries even for a direct path hit.
The PR runner must therefore check those paths itself. A shared configuration change
should exercise regular suites without pulling in unrelated installs or browsers.
When impact is unknown, retain the engine smoke test.

A full lane schedules every entry and exports PANTHEON_RUN_LOCK_HELD=full.
Delegate testing to scripts/verify there. Check the release plan for exactly one
verify invocation, with no other Vitest, build or smoke invocation from the map.
Do not change release internals, the host scheduler or the macOS fixes in PANT-4659.
