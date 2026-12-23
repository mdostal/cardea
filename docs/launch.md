# Launch prep (PANT-2695)

This records what is ready for Cardea to go public and what is left for the founder. The repository stays private until the founder makes it public.

## Ready

- **Licence**: MIT in `LICENSE` (copyright Mathew Dostal, the same holder as the other public Dostal Technology repos), with `"license": "MIT"` in the package manifests. `main` shows no licence on GitHub until the next release from `dev` reaches it.
- **Quickstart**: README "Install in five minutes" runs from a clean clone. PANT-2697 (PR #235) rehearsed it on a clean machine with `scripts/install-rehearsal` (`INSTALL REHEARSAL OK total=58s`), and `scripts/docs-check` keeps the README and the rehearsal script in step.
- **oss-audit**: GO on `dev` at `36f467de` (2026-12-16), with gitleaks 8.30.1 over the full history: 0 real secrets (6 test-fixture findings, all fakes under `test/` or `e2e/`), 0 hardcoded paths or hosts, no committed env or key files, licence and README present, 0 proprietary references with the extra markers `firefly-events`, `flayr.social`, the operator's address and `@gmail.com`.
- **History grep** (every branch, 1636 commits, added lines only): no personal home-directory paths; no private or tailnet addresses beyond the RFC 1918 and CGNAT range constants in code and a `tail1234` test value; no real phone numbers; e-mail addresses are placeholders only (`example.invalid`, `cardea.test`, `zoom.us` fixtures, a dependency author); calendar links are only Cal.com and Calendly documentation pages and a fixture user. The only real names are the operator's own public brand (Dostal Technology, the "Mini Dostal" demo persona). Commits carry the operator's own author addresses, as in the other public repos.
- **History decision**: keep the history. Nothing in it needs removing, so the existing repository is made public as it is, with no rename to `cardea-internal` and no fresh public copy (unlike Ariadne, whose history held flayr data). The internal planning files (`.pHive/`, `KICKOFF.md`, `docs/handoff-epic-*.md`) go public with it; they hold no secrets or customer data.
- **Pages shell**: the `gh-pages` branch (no shared history) holds a placeholder `index.html` (`noindex`) and `.nojekyll`. Its own README says how to drop the pages in. `/docs` is not used because GitHub Pages is public even for a private repository, so serving `/docs` would publish these developer docs early.
- **Homepage**: the repository homepage is set to `https://mdostal.github.io/cardea/`, the URL the other god repos use.

## Left for the founder

1. Drop the launch pages into the `gh-pages` branch (replace `index.html`, add assets).
2. Make the repository public.
3. Turn on GitHub Pages (branch `gh-pages`, folder `/`). The current GitHub plan refuses Pages on a private repository, so this has to come after step 2; a command for it is in the PANT-2695 comment.
4. Release `dev` to `main` so the default branch shows the licence and the current README.
5. Turn on the Cardea entries in the product lineup (tools.mdostal.com and mdostal.com) once the pages are up.
