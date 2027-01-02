<!-- Cardea runs no GitHub Actions (D44). Run `npm run verify` locally and
     paste the result here; the maintainers' gate and the review closer merge. -->

## What changed

<!-- One or two sentences on what this PR does and why. -->

Ticket: PANT-<n>
Phase: <!-- e.g. F1a -->
Story: <!-- story ids, e.g. f1-licence-template -->

## Verify

Tail of `npm run verify`, run from the repository root (the last line is `VERIFY OK <commit>`):

```text

```

## Security lint

<!-- The table of `npm run security:lint -- --report`, or "no change" when the counts did not move. A rise
     in a rule means a sensitive behaviour has a new place: say which file and why. -->

```text

```

## Gate summary

<!-- Filled by `scripts/gate-summary` or the build lane. Replace the block
     whenever the head changes. -->

<!-- pantheon-gate -->
<!-- /pantheon-gate -->

## Demonstration

The slice's demonstration commands and their output:

```text

```

## Checklist

- [ ] `npm run verify` passed locally on the head of this branch
- [ ] The gate summary is current (its `head=` matches this PR's head)
- [ ] No personal data: no real names, addresses, host paths, domains or secrets in the diff
- [ ] Docs updated (README, `docs/`) where behaviour or setup changed
- [ ] A person read the `.pHive/` scrub diff (where this PR changes `.pHive/`)
