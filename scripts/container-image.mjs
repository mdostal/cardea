// The one place that names the published container image (PANT-5039). The registry namespace is not
// chosen yet: change the name here and nowhere else. `compose.yaml` and the README's "Container"
// section carry it for a reader, and test/scripts/container-release.test.ts fails while they differ.

/** The image, without a tag. Every release is published as `<IMAGE>:<version>`. */
export const IMAGE = 'ghcr.io/mdostal/cardea';

/** The processors every release image is built for. The base image's index covers both. */
export const PLATFORMS = ['linux/amd64', 'linux/arm64'];
