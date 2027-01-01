import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { profileOf, profileReady, signInCommand } from '../../src/adapters/channel/meet-browser/chrome.js';
import { testHomeRoot } from '../support/test-home.js';

it('S10.03 offers only a visible sign-in command, reusing the dedicated directory', () => {
  const dir = testHomeRoot();
  expect(profileReady(dir)).toBe(false);
  // The profile's own password store, as the Chrome on the separate display uses (PANT-3218).
  expect(signInCommand(dir)).toBe(
    `google-chrome-stable --user-data-dir='${dir}/chrome' --password-store=basic https://meet.google.com/`,
  );
  expect(signInCommand("/desk's folder")).toContain("'/desk'\\''s folder/chrome'");
  mkdirSync(profileOf(dir));
  writeFileSync(join(profileOf(dir), 'Local State'), '{}');
  expect(profileReady(dir)).toBe(true);
});
