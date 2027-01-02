# Building the website

The website is one static page in `site/` with the browser demo under `demo/`. `scripts/site-build` puts both into one folder.

```sh
npm run build                               # builds the demo into apps/operator-ui/dist-demo
scripts/site-build --version 0.1.0          # writes dist-site/: index.html, its CSS, script, logos, face/ and demo/ (npm run build first)
```

`--version` points the Mac button at that release's `Install-Cardea-<version>.zip`; without it the button goes to the latest release page. `--out <folder>` writes somewhere else. The build refuses to run without the demo, and fails when the page names a claim whose live check has not passed without saying it is not proven, or loads anything from another host. When a live check passes, build again: the "not proven yet" list and the page's markers follow `docs/live-checks.yaml`.

To publish, copy the contents of `dist-site/` to the root of the `gh-pages` branch (keep `.nojekyll`), commit and push. The site is then at `https://mdostal.github.io/cardea/` and the demo at `https://mdostal.github.io/cardea/demo/`.
