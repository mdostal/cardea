// The pinned Google Chrome Stable package that `cardea setup chrome` installs. Verified on 2027-01-01: both
// packages were downloaded from Google's pool and hashed locally, and each hash matched the SHA256 that
// Google's own package index gives for it (https://dl.google.com/linux/chrome/deb/dists/stable/main/binary-<arch>/Packages,
// the fields Version, Filename, Size and SHA256 of google-chrome-stable). To move the pin, repeat that check
// for every entry; never copy a hash without downloading the package. Move it with each Cardea release.

export interface ChromePackagePin {
  /** The package file in Google's pool. */
  file: string;
  /** Its size in bytes, as the index gives it. */
  size: number;
  /** SHA-256 of the package, checked before anything is unpacked. */
  sha256: string;
}

export interface ChromePins {
  version: string;
  /** The download address of a package of this version. */
  url(file: string): string;
  /** Keyed by `process.arch`. A missing key means Google makes no Linux package for that processor. */
  packages: Readonly<Record<string, ChromePackagePin>>;
}

const VERSION = '159.0.8154.112-1';

export const CHROME_PINS: ChromePins = {
  version: VERSION,
  url: (file) => `https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/${file}`,
  packages: {
    x64: {
      file: `google-chrome-stable_${VERSION}_amd64.deb`,
      size: 151_773_312,
      sha256: '41145cd1d7b45a1e6138cb5dd57af3ceadd500693c011638c9befc8be8cede84',
    },
    arm64: {
      file: `google-chrome-stable_${VERSION}_arm64.deb`,
      size: 141_972_020,
      sha256: '532edb79c34742f2c1a474581ac519c0bcb9fa0a9428e69aa581334e52646d5b',
    },
  },
};
