# Design discussion: cardea-s31-launch

## 1. Goal
A person who has never opened a terminal downloads one file, double-clicks it and reaches the setup page. A stranger who finds Cardea sees in a minute what it is, tries it in the browser, and installs it. The first public version is a signed release, and every later one arrives by the update that already exists.

## 2. Approach
### 2.1 One installer, two ways in
The Mac app is a thin window around `scripts/install`: it carries the script of its own release, runs it, shows its lines as steps, and hands over to the browser. No second install logic. It is a zip with `Install Cardea.app`, put together from plain files, so the Linux check can build and test it; only signing needs a Mac.

It asks for no password, writes nowhere the script does not, and says what it will do before it starts. An error is shown in the window in plain words with the log's place and a Try again button.

Double-clicked again on a computer with Cardea, it updates, as the script does.

### 2.2 The script installs a signed release
`scripts/install` with no `--ref` takes the newest published release, checks its signature with the key and message format `install-server` uses, and stops on a mismatch with nothing installed. `--ref` still takes a branch for developers and says so. Until a release is published it says there is none yet.

### 2.3 Signing the app
With a Developer ID certificate on the build Mac, the release step signs, has Apple check it, and staples the result. Without one the app is still built, and its page shows the exact clicks the Mac asks for. The release is not held back for a certificate, but f04 is then judged on what a person really meets, warning included.

### 2.4 Linux and Windows
The terminal line stays the way in. A file that needs its own permission change before it opens is no easier. The page says this plainly instead of offering a button that fails.

### 2.5 The website
One page, source in `site/` on `dev`, copied to `gh-pages` by a script with the demo under `demo/`. First screen: what it does, a sound or picture of a call, **Install** and **Try it in your browser**. Then: how a call goes, what sets it apart, what it costs to run (from adapters' own price facts, with their dates), what is not proven yet, questions people ask, and the licence. The download button names the computer it is for. All people, companies and numbers in it are invented. No tracking and nothing loaded from another host.

The pages of the release and the site share one list of claims: the live checks in `docs/live-checks.yaml`. A claim whose check has not passed is not made or is marked.

### 2.6 README
Its first screen becomes the site's: what it is, install, try it. The Pantheon parts move to `docs/`. The mythology keeps one short paragraph.

### 2.7 Order of going public
1. Everything below merged to `dev`; full check. 2. Release pull request to `main`, tag, signed release files. 3. Repository public. 4. Release published, Pages on. 5. From a computer signed in to nothing: the site, the demo, the line, the app. 6. Only then the tools page and announcements, each with the operator's yes. Steps 3 and 6 are the operator's press or their word in chat.

## 3. Decisions proposed
- **D149** An install without `--ref` takes the newest signed release and refuses a bad signature.
- **D150** Double-click install is for the Mac. Linux and Windows keep the one line.

## 4. Risks
- The unsigned Mac app puts people off: shown honestly, judged again by the personas, replaced as soon as a certificate is there.
- The site promises what has not been proven: the shared list of claims, tested.
- Old internal wording goes public: a word list in `docs-check` for the README and the site.

## 5. Open questions, with the default taken
1. Whose name signs the Mac app? Default: unsigned at first; a certificate can be added without a new version of the plan.
2. Own web address? Default: the GitHub Pages address.

## 6. Scale
Medium. Built in slices that each leave the product working; no separate horizontal plan. Slice 1: signed release install. Slice 2: Mac app. Slice 3: README and site. Slice 4: release and going public.

## 7. Answers to the grill
- **T1** f04 is decided by s31-newcomer-check on the real thing, not by assertion.
- **T2** 2.2 gives a plain "no release yet" until step 4; the README keeps `--ref` out of the quick start.
- **H1** The app carries the script of its own release and passes that version, so app and program cannot differ.
- **H2** The app starts its work outside the read-only place macOS runs downloaded apps from; tested with the quarantine flag set.
- **H3** The demo is served from a subfolder without response headers, as Pages sets none; the story proves the policy as a meta tag.
- **H4** Building on the person's computer takes minutes and needs disk: the app says how long and checks free space first.
- **V1** "Release" means the signed, published files; the merge to `main` is called the merge.
- **C1** Announcement drafts, the operator's page and any real name stay out of this repository.
- **P1** The site offers no hosted or paid version (D8).
