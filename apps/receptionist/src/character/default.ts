// Resolves the bundled default character folder (drawn from the Doorway Voice logo, D66).
import { fileURLToPath } from 'node:url';

/** Absolute path to the bundled default character folder (`character.yaml` + `idle.png`). */
export function defaultCharacterDir(): string {
  return fileURLToPath(new URL('./default', import.meta.url));
}
