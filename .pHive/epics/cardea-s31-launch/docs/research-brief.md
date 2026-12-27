# Research brief: cardea-s31-launch

Read on 27 December 2026 at `dev` 012832e42. Nothing was run on a customer's computer.

## What was asked
0.1 to `main`, then the repository public; an install by double-click as well as by the terminal line; a website on GitHub Pages checked with three Ariadne passes; an entry on the operator's tools page; announcements as drafts only.

## What exists
- `scripts/install` (420 lines) installs on macOS and Linux from one pasted line. It brings its own Node, builds in its own folder, needs no administrator password, runs Cardea in the background (launchd or a systemd user unit) and opens the setup signed in (D135).
- It downloads the **source of a branch** (`main` by default) over https from GitHub. It does not check Cardea's release signature. `scripts/install-server` (lines 176-185) and `cardea update` do.
- `docs/updates.md`: updates come from signed releases, source `github:<owner>/<repo>` or a folder. No GitHub release has been published; tags up to v0.1.0-dev.39 are local.
- `docs/demo.md`: `apps/operator-ui/dist-demo` is the whole page with example data, as plain static files that can be hosted under any path.
- `docs/launch.md`: licence, history decision and the placeholder `gh-pages` branch are ready. GitHub Pages needs a public repository on the present plan.
- `scripts/release-gate.mjs`: three persona findings would block a release: f04 (install needs a terminal, 13 of 15 personas), f14, f114. Only the operator may accept one.
- README opens with "the pre-booking receptionist god" and carries Pantheon sections a stranger cannot place.
- History scan of 27 December: no real key, number or private address in 277 branches, 679 pull requests and their comments (PANT-2704).

## What the systems allow
- **macOS:** a downloaded app that Apple has not checked is stopped at the first double-click. It opens only through System Settings, Privacy & Security, Open Anyway (https://support.apple.com/en-us/102445). An app signed with a Developer ID and checked by Apple opens after one question.
- The Mac used for builds has `notarytool` and `pkgbuild`, and no signing certificate.
- **Linux:** double-clicking a `.deb` is unreliable: guides differ on whether Ubuntu's own store takes a local file (https://ubuntuhandbook.org/index.php/2023/10/local-deb-file-ubuntu-23-10/, https://linuxconfig.org/ubuntu-26-04-no-app-deb-files). Not tried here.
- **Windows:** the terminal line inside Ubuntu, as today.

## inconsistency_risk_signals
- The finding f04 is said to be "answered by the installer", but an unsigned app replaces a terminal by a security warning.
- The README line fetches from `main`, which holds none of the product until the release and answers 404 until the repository is public.
- "Release" means three things here: the merge to `main`, the tag, and the signed archive that updates read.
