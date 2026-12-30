# Shared update contract (PANT-4503)

Cardea is an installed service. Use the shared verifier and classifier for its public channel.
Keep the existing archive signature, home-aware lock, journal, service control and recovery.
A timer may install only a guarded easy offer while idle. Bind manual consent to signed bytes
so a moving latest URL cannot change the approved release. Recheck the switch before stopping.
Verify the stopped databases against the snapshot before swapping. Test with temporary keys,
a corrupt download, busy and disabled installs, breaking consent and failed health.

The public source checkout must build offline from private GitHub repositories. Stage the
pinned updater core at release build time. Never fetch executable code at update time outside
the signed archive. Keep release signing and publication separate from development checks.

## Building a release

The checked-in release.json describes the legacy v0.1.0 archive for comparison. It is unsigned
and must never be offered to installs. The current public channel requires the manifest signature
and the original archive signature. Custom mirrors retain the original archive protocol.

1. On a trusted release machine, build the private @mdostal/updater checkout pinned in
   scripts/stage-updater.mjs with npm ci. Set CARDEA_UPDATER_CORE to its absolute dist/src/core
   path. The release builder checks both files against fixed digests. Ensure redistribution
   of that private runtime is approved before publishing. Source-only archives lack this feature.
2. Put the Vulcan executable on PATH. Build the tagged main checkout and save the successful
   scripts/verify output outside it. Run scripts/release-sign.mjs and scripts/release-files
   as described in [Updates](updates.md). Use a mounted Portunus key. Keep output outside git.
3. Set CARDEA_PREVIOUS_RELEASE to the previous trusted release.json with its saved surface.json
   beside it. For the first transition use the checked-in baseline and extract the surface from
   a trusted v0.1.0 build. Keep these files private to the release process. Save the candidate
   scripts/release-surface output for the next release. The registry runs scripts/release-guard
   --test on development changes. Actual signing always compares against the prior release.
4. Provide notes JSON containing kind, summary, changes, breaks, min_from and data_reversible.
   Run `node scripts/sign-manifest.mjs OUTPUT NOTES KEY VERIFY_LOG` after fetching origin/main.
   Check the output and upload the release files, including release.json and release.json.sig,
   only through the normal manual release. Recheck anonymous discovery afterwards.

## Operator controls

Use update mode auto for unattended guarded easy updates. The timer remains opt-in.
Run `cardea update check --json` to review the summary and warnings before using the returned
command with --confirmation. Changes to a breaking manifest invalidate approval.
Setting updates to false in the home's settings.json also disables manual checks and installs.
The operator listener exposes authenticated GET /.well-known/pantheon-update. The CLI and timer
print the success notice after health passes. The existing seven-day caller-data retention and
contact erasure rules still apply to the database copy. Install settings are in instance.db.
