// Which Chrome the meeting parts of the load test use (PANT-4297): the one that was named, else the one that
// `cardea setup chrome` put into a Cardea home of this device, else one on the PATH.
import { accessSync, constants, readdirSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const IN_HOME = 'chrome-stable/opt/google/chrome/chrome';
const ON_PATH = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser'];

/** The Cardea homes of this account, as the files of its services name them. */
export function homesOf(configHome) {
  const units = join(configHome, 'systemd', 'user');
  let files;
  try {
    files = readdirSync(units).filter((name) => /^cardea.*\.service$/.test(name));
  } catch {
    return [];
  }
  return files.flatMap((name) => {
    try {
      return /^Environment="?CARDEA_HOME=([^"\n]+?)"?\s*$/m.exec(readFileSync(join(units, name), 'utf8'))?.[1] ?? [];
    } catch {
      return [];
    }
  });
}

export function findChrome({ given, homes = [], path = '' }) {
  const files = given
    ? [given]
    : [
        ...homes.map((home) => join(home, IN_HOME)),
        ...path.split(delimiter).flatMap((dir) => ON_PATH.map((name) => join(dir, name))),
      ];
  return files.find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}
