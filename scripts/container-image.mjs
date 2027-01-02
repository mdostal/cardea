// The published container image, named in apps/receptionist/src/project.ts. `compose.yaml` and the README's "Container"
// section carry it for a reader, and test/scripts/container-release.test.ts fails while they differ.
import { PROJECT } from '../apps/receptionist/src/project.ts';

/** The image, without a tag. Every release is published as `<IMAGE>:<version>`. */
export const IMAGE = PROJECT.image;

/** The processors every release image is built for. The base image's index covers both. */
export const PLATFORMS = ['linux/amd64', 'linux/arm64'];
