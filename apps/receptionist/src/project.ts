// Who publishes this Cardea: the one place in the source that names the repository, the website, the logo and the
// container image. Code, scripts and the demo page read them here; no other file under `src` spells them.
//
// A copy published by somebody else changes this file. One install overrides what it needs in its settings:
//   - `update.source` (`cardea update source`): where releases come from. It waits for a person at the terminal, and
//     a release is installed only when a key in `release-keys/` signed it, whatever the source is.
//   - `project.logo_url` (`cardea settings install set`): the picture Google Meet shows beside the side panel.
export const PROJECT = Object.freeze({
  /** `<owner>/<repository>` on GitHub. */
  repository: 'mdostal/cardea',
  website: 'https://mdostal.github.io/cardea/',
  /** A public picture, at least 128 pixels wide. */
  logo: 'https://mdostal.github.io/cardea/demo/icon-192.png',
  /** The container image, without a tag. */
  image: 'ghcr.io/mdostal/cardea',
});

/** The page of a repository on GitHub. */
export const repositoryUrl = (repository: string = PROJECT.repository): string => `https://github.com/${repository}`;

/** Where the files of a repository's releases are: `<this>/v<version>/<name>`. */
export const releasesUrl = (repository?: string): string => `${repositoryUrl(repository)}/releases/download`;
