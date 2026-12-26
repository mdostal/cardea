// Runs one reading of a site into the checked list of a receptionist (PANT-3520). The receptionist's file is opened
// for each step and never held while a page is fetched, so a slow site blocks nothing. Whether it still goes on is
// asked of the file before every request: a person stops it from any process, and a reading whose process ended is
// shown as stopped once its mark is old.
import type { HomePath } from '../home/resolve.js';
import { addPage, beatReading, endReading, offerLooks, startReading } from '../knowledge/facts-store.js';
import { pageName } from '../knowledge/page.js';
import { readSite, siteAddress } from '../knowledge/site.js';
import { factsOfPage } from '../knowledge/site-facts.js';
import type { Slug } from '../store/slug.js';
import { withReceptionistFile } from './meetings-access.js';

/** The address as it is kept and shown: never with a query, a fragment or a password in it. */
function shownAddress(typed: string): string {
  try {
    return pageName(siteAddress(typed));
  } catch {
    return typed.replace(/[?#].*$/s, '').slice(0, 300);
  }
}

/**
 * Starts reading `address`; undefined while another reading runs. `done` settles when it ended, however it ended,
 * and never fails.
 */
export async function startSiteReading(
  home: HomePath,
  slug: Slug,
  address: string,
): Promise<{ done: Promise<void> } | undefined> {
  const id = await withReceptionistFile(home, slug, (store) => startReading(store, shownAddress(address), Date.now()));
  return id === undefined ? undefined : { done: read(home, slug, id, address) };
}

async function read(home: HomePath, slug: Slug, id: number, address: string): Promise<void> {
  const seen = new Set<number>();
  try {
    const { end, reason } = await readSite(address, {
      going: () => withReceptionistFile(home, slug, (store) => beatReading(store, id, Date.now())),
      look: (looks) => withReceptionistFile(home, slug, (store) => offerLooks(store, looks)),
      page: async ({ url, state, text, format }) => {
        const { facts, leftOut } =
          text === undefined || format === undefined ? { facts: [], leftOut: 0 } : factsOfPage(text, format, url);
        const page = {
          url,
          state: state === 'read' && facts.length === 0 ? ('empty' as const) : state,
          facts,
          leftOut,
        };
        await withReceptionistFile(home, slug, (store) => addPage(store, id, page, seen, Date.now()));
      },
    });
    await withReceptionistFile(home, slug, (store) => endReading(store, id, end, reason, Date.now()));
  } catch {
    // The receptionist was removed, or its file cannot be written: what was read stays, and nothing else is said here.
    await withReceptionistFile(home, slug, (store) =>
      endReading(store, id, 'failed', 'Reading stopped on a problem here, not on the website. Try again.', Date.now()),
    ).catch(() => undefined);
  }
}
