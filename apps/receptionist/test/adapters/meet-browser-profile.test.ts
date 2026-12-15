import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { profileOf, profileReady, signInCommand } from '../../src/adapters/channel/meet-browser/chrome.js';

it('S10.03 offers only a visible sign-in command, reusing the dedicated directory', () => {
  const dir = process.env.CARDEA_HOME as string;
  expect(profileReady(dir)).toBe(false);
  expect(signInCommand(dir)).toBe(`google-chrome-stable --user-data-dir='${dir}/chrome' https://meet.google.com/`);
  expect(signInCommand("/desk's folder")).toContain("'/desk'\\''s folder/chrome'");
  mkdirSync(profileOf(dir));
  writeFileSync(join(profileOf(dir), 'Local State'), '{}');
  expect(profileReady(dir)).toBe(true);
});
