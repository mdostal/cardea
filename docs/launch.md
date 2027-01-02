# Launch prep (PANT-2695)

This records what is ready for Cardea to go public and what is left for the founder. The founder said on 2026-12-28 that the code, the release and the website go public with 0.1.0 (D151).

## Ready

- **Licence**: MIT in `LICENSE` (copyright Mathew Dostal, the same holder as the other public Dostal Technology repos), with `"license": "MIT"` in the package manifests. `main` shows no licence on GitHub until the next release from `dev` reaches it.
- **Quickstart**: README "Install in five minutes" runs from a clean clone. PANT-2697 (PR #235) rehearsed it on a clean machine with the install rehearsal (`INSTALL REHEARSAL OK total=58s`). The rehearsal script lives in the companion repository from 0.1.3 (`scripts/installers/install-rehearsal` there), where a test keeps it and the README in step.
- **oss-audit**: GO on `dev` at `36f467de` (2026-12-16), with gitleaks 8.30.1 over the full history: 0 real secrets (6 test-fixture findings, all fakes under `test/` or `e2e/`), 0 hardcoded paths or hosts, no committed env or key files, licence and README present, 0 proprietary references with the extra markers `firefly-events`, `flayr.social`, the operator's address and `@gmail.com`.
- **History grep** (every branch, 1636 commits, added lines only): no personal home-directory paths; no private or tailnet addresses beyond the RFC 1918 and CGNAT range constants in code and a `tail1234` test value; no real phone numbers; e-mail addresses are placeholders only (`example.invalid`, `cardea.test`, `zoom.us` fixtures, a dependency author); calendar links are only Cal.com and Calendly documentation pages and a fixture user. The only real names are the operator's own public brand (Dostal Technology, the "Mini Dostal" demo persona). Commits carry the operator's own author addresses, as in the other public repos.
- **History decision**: keep the history. Nothing in it needs removing, so the existing repository is made public as it is, with no rename to `cardea-internal` and no fresh public copy (unlike Ariadne, whose history held flayr data). The internal planning files (`.pHive/`, `KICKOFF.md`, `docs/handoff-epic-*.md`) go public with it; they hold no secrets or customer data.
- **Pages shell**: the `gh-pages` branch (no shared history) holds a placeholder `index.html` (`noindex`) and `.nojekyll`. Its own README says how to drop the pages in. `/docs` is not used because GitHub Pages is public even for a private repository, so serving `/docs` would publish these developer docs early.
- **Homepage**: the repository homepage is set to `https://mdostal.github.io/cardea/`, the URL the other god repos use.

- **Website** (PANT-3697): one static page in `site/` with the browser demo under `demo/`, built into one folder by `scripts/site-build` (below). The page says what Cardea does, offers Install (the app on a Mac, the terminal line with a copy button on Linux and Windows) and Try it in your browser, lists the costs from the adapters' price facts with the day each was read, says what is not proven live yet, and has a FAQ and the licence. The second step (PANT-3713) adds Doorway, the bundled face, drawn by the operator UI's own face code (`apps/operator-ui/src/site-face/`, built to `dist-site-face/` and copied to `face/`; the 3D part loads only when asked for), five checkable cards of what sets Cardea apart, each linked to its documentation, the maker's other tools, and a ◇ mark that links to the not-proven list instead of repeating it. It loads nothing from another host, sets no cookie and carries its content policy in a `<meta>` tag, because GitHub Pages sends no headers. `npm run ui:e2e:site -w @cardea/operator-ui` checks the built folder in a browser and `scripts/docs-check` checks its claims against `docs/live-checks.yaml`; both run in `scripts/verify`.

## Building the website

```sh
npm run build                               # builds the demo into apps/operator-ui/dist-demo
scripts/site-build --version 0.1.0          # writes dist-site/: index.html, its CSS, script, logos, face/ and demo/ (npm run build first)
```

`--version` points the Mac button at that release's `Install-Cardea-<version>.zip`; without it the button goes to the latest release page. `--out <folder>` writes somewhere else. The build refuses to run without the demo, and fails when the page names a claim whose live check has not passed without saying it is not proven, or loads anything from another host. When a live check passes, build again: the "not proven yet" list and the page's markers follow `docs/live-checks.yaml`.

To publish, copy the contents of `dist-site/` to the root of the `gh-pages` branch (keep `.nojekyll`), commit and push. The site is then at `https://mdostal.github.io/cardea/` and the demo at `https://mdostal.github.io/cardea/demo/`.

## How 0.1.0 went public (2026-12-28)

All steps were done in this order on 2026-12-28; use the same order for the next release (steps 2 and the Pages switch happen only once).

1. [x] Version bump merged to `dev`, `dev` merged to `main`, `v0.1.0` tagged on `main`.
2. [x] History, open issues and pull requests scanned again, then the repository made public.
3. [x] Signed release files published (`../cardea-ops/scripts/release-files`), checked against `SHA256SUMS`.
4. [x] Built website copied to `gh-pages`, GitHub Pages turned on (branch `gh-pages`, folder `/`).
5. [x] From computers signed in to nothing: the site and the demo opened without an error; the install line worked on an empty Ubuntu 24.04 (73 s) and the Mac app on a Mac (80 s); an older install saw the new release on GitHub. Replacing the program was proven on a real install that reads the same signed files from a folder, not yet from GitHub.
6. [x] The maker's tools page lists it. Announcements are the founder's to post.

Not covered by these runs: the warning macOS shows when a downloaded, unsigned app is first opened, because the test Mac had nobody signed in at its screen, and Windows, which gets its own double-click installer in the next release (epic s32).

If a published file turns out to be wrong, delete the GitHub release first (installs then stay on what they have), fix, and publish the next version. Never replace the files of a published version.
