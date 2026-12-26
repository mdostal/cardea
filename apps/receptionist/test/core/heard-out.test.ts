// PANT-3540: after a seller or a would-be partner was heard out, a draft contact with the kind is held in the
// outbox even with no contact book chosen, and an ask for a one-page summary is held as a draft email that
// waits for the operator's yes. Fakes only: no mail is sent, no model.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listRows } from '../../src/contacts-outbox/store.js';
import { fileHeardOutCaller } from '../../src/core/heard-out.js';
import { ONE_PAGER_SUBJECT, SELLER_ONE_PAGER_SUBJECT } from '../../src/dispatch/one-pager.js';
import { listHeldReplies } from '../../src/replies/store.js';
import { SLUG, storeConnections, withStore } from '../dispatch/support.js';
import { slug } from '../store/fixtures.js';
import { type FakeInstall, fakeInstall, NO_PHONE } from '../support/fake-providers.js';

let h: FakeInstall;
beforeEach(async () => {
  h = fakeInstall();
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
});

const AT = '2026-12-18T10:00:00.000Z';
const CONTACT = 'ct_aaaaaaaaaaaaaaaaaaaaaaaa';

async function file(heard: Parameters<typeof fileHeardOutCaller>[1], connected = true, onePager = true) {
  const warned: string[] = [];
  await withStore(h.home, async (store) => {
    if (connected) await storeConnections(store, [{ autonomy: 'approve_before_send' }]);
  });
  const { openReceptionistFile } = await import('../../src/store/receptionist-store.js');
  const opened = await openReceptionistFile(h.home, slug(SLUG));
  try {
    await fileHeardOutCaller(
      {
        home: h.home,
        store: opened.store,
        slug: slug(SLUG),
        kind: 'call',
        now: () => AT,
        warn: (_e, message) => warned.push(message),
      },
      heard,
      { sessionId: 'call-1', contactId: CONTACT, endedAt: AT, onePager },
    );
    const rows = opened.store.installMemory
      ? await listRows(opened.store.installMemory, opened.store.receptionistId)
      : [];
    return { rows, warned };
  } finally {
    await opened.close();
  }
}

describe('after hearing someone out (PANT-3540)', () => {
  it('holds a draft contact with the kind and a held ask for one page', async () => {
    const { rows, warned } = await file({
      kind: 'seller',
      name: 'Sam Example',
      company: 'Example Leads',
      email: 'sam@example.com',
      offer: 'Lead lists.',
    });
    expect(warned).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'waiting', proposal: { trusted: { outcome: 'seller' } } });
    const held = await withStore(h.home, (store) => listHeldReplies(store));
    // The dispatch is waiting for the running service to draft it: nothing was sent.
    expect(held.every((r) => r.state === 'held')).toBe(true);
    const dispatches = await withStore(h.home, (store) =>
      store.all<{ source: string; subject: string; submitted_via: string }>(
        'select source, subject, submitted_via from dispatches',
      ),
    );
    expect(dispatches).toEqual([
      { source: 'seller_intake', subject: SELLER_ONE_PAGER_SUBJECT, submitted_via: 'receptionist' },
    ]);
  });

  it('a would-be partner is asked in the partner wording', async () => {
    await file({ kind: 'partner', name: 'Pat Example', email: 'pat@example.com' });
    const subjects = await withStore(h.home, (store) =>
      store.all<{ subject: string }>('select subject from dispatches'),
    );
    expect(subjects).toEqual([{ subject: ONE_PAGER_SUBJECT }]);
  });

  it('without an address the contact is still filed and no ask is held', async () => {
    const { rows, warned } = await file({ kind: 'partner', name: 'Pat Example' }, false);
    expect(rows).toHaveLength(1);
    expect(warned).toEqual([]);
    expect(await withStore(h.home, (store) => store.all('select id from dispatches'))).toEqual([]);
  });

  it('with no mail connection the ask is reported as not held, and the contact is filed', async () => {
    const { rows, warned } = await file({ kind: 'seller', email: 'sam@example.com' }, false);
    expect(rows).toHaveLength(1);
    expect(warned).toEqual(['the ask for a one-page summary was not held']);
  });
});
