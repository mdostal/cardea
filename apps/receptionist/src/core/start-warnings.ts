// What `cardea start` warns about before a meeting fails on it (PANT-3268): a ready receptionist that
// joins meetings by browser while no Google Chrome Stable is found for the service. Without it every
// Google Meet join fails with chrome_missing.
import { MEET_BROWSER_ID, stableChrome } from '../adapters/index.js';
import type { ReceptionistStatus } from '../operations/types.js';
import { meetingsOf } from '../settings/schema.js';
import { receptionistSettings } from '../settings/service.js';
import type { HomePath, Slug } from '../store/slug.js';

/** One line per ready receptionist that joins by browser while Chrome is missing; none when it is found. */
export async function chromeWarnings(
  home: HomePath,
  receptionists: readonly ReceptionistStatus[],
  chrome: () => string | undefined = () => stableChrome(home),
): Promise<string[]> {
  const browser: string[] = [];
  for (const receptionist of receptionists) {
    if (receptionist.state !== 'ready') continue;
    try {
      const stored = await receptionistSettings(home, receptionist.slug as Slug);
      if (stored.ok && meetingsOf(stored.settings.document).joiners.some((joiner) => joiner.id === MEET_BROWSER_ID)) {
        browser.push(receptionist.slug);
      }
    } catch {
      // A receptionist whose settings cannot be read is reported by its own status, not here.
    }
  }
  if (browser.length === 0 || chrome() !== undefined) return [];
  return browser.map(
    (slug) =>
      `Warning: ${slug} joins meetings by browser, and no Google Chrome was found. Run cardea setup chrome, or put google-chrome-stable on the PATH of the shell that starts Cardea, then restart it.`,
  );
}
