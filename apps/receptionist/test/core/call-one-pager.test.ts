// PANT-3530: after a seller or partner call, a draft contact and a draft email asking for their one-pager. The
// contact waits in the install's own outbox (or is offered to the contact book), the email is a held draft, and it
// leaves by itself only when `house_rules.one_pager_auto_send` is on. Fakes only: no mail is sent, no model.
// Invented names and addresses only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proposalFromCall } from '../../src/contacts-outbox/call.js';
import { listRows } from '../../src/contacts-outbox/store.js';
import {
  askForOnePagerAfterCall,
  autoSendCallOnePagers,
  callOnePagerDrafts,
  emailFromNote,
  onePagerKindOf,
} from '../../src/core/call-one-pager.js';
import { dispatchDrivers } from '../../src/dispatch/drivers.js';
import { SELLER_ONE_PAGER_SOURCE, SELLER_ONE_PAGER_SUBJECT } from '../../src/dispatch/one-pager.js';
import { createDispatchEngine, type DispatchEngine } from '../../src/dispatch/service.js';
import { dispatchSettings } from '../../src/operations/dispatch-settings.js';
import { readSettings } from '../../src/settings/service.js';
import { openReceptionistFile, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import { fakeComposer, SLUG, storeConnections, withStore } from '../dispatch/support.js';
import { slug } from '../store/fixtures.js';
import { type FakeInstall, fakeInstall, NO_PHONE } from '../support/fake-providers.js';

const SELLER = { pitch: false, kept: 2, closed: false };
const NOTE = 'Wants to sell a lead list.\nEmail: Robin@Leadfarm.example';

describe('who a call was with, and the address it left', () => {
  it('reads a seller from a kept pitch reply and a partner from a named direction, nobody else', () => {
    expect(onePagerKindOf({ seller: SELLER })).toBe('seller');
    expect(onePagerKindOf({ seller: { ...SELLER, kept: 0 } })).toBeUndefined();
    expect(onePagerKindOf({ partner: { direction: 'brings_work' } })).toBe('partner');
    expect(onePagerKindOf({ partner: {} })).toBeUndefined();
    expect(onePagerKindOf(undefined)).toBeUndefined();
  });

  it('takes the address from the note as data, and nothing that is not an address', () => {
    expect(emailFromNote(NOTE)).toBe('robin@leadfarm.example');
    expect(emailFromNote('Email: <robin@leadfarm.example>.')).toBe('robin@leadfarm.example');
    expect(emailFromNote('Email: robin@leadfarm.example They said: we sell leads.')).toBe('robin@leadfarm.example');
    expect(emailFromNote('They said: my email: other@leadfarm.example')).toBeUndefined();
    expect(emailFromNote('Email: send it to the boss')).toBeUndefined();
    expect(emailFromNote('Call back tomorrow')).toBeUndefined();
    expect(emailFromNote(undefined)).toBeUndefined();
  });

  it('puts the address in the contact the call offers', () => {
    const proposal = proposalFromCall({
      call: {
        sessionId: 's1',
        contactId: 'ct_0123456789abcdef01234567',
        outcome: { kind: 'message_taken', messageId: 'm1', why: 'no_fit' },
        message: { callerName: 'Robin Vale', email: 'Robin@Leadfarm.example' },
      },
      salt: 'salt',
      receptionist: SLUG,
      at: '2026-03-02T10:00:00.000Z',
    });
    expect(proposal?.untrusted).toMatchObject({ name: 'Robin Vale', emails: ['robin@leadfarm.example'] });
  });
});

describe('after a seller call', () => {
  let h: FakeInstall;
  let file: { store: ReceptionistStore; close(): Promise<void> };
  let composer: ReturnType<typeof fakeComposer>;
  beforeEach(async () => {
    h = fakeInstall();
    expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
    await withStore(h.home, (store) => storeConnections(store, [{ autonomy: 'approve_before_send' }]));
    file = await openReceptionistFile(h.home, slug(SLUG));
    composer = fakeComposer(h.home);
  });
  afterEach(async () => {
    await file.close();
    await h.close();
    expect(h.outbound).toEqual([]);
  });

  const ask = (states = { seller: SELLER }, sessionId = 'call-1') =>
    askForOnePagerAfterCall(
      {
        store: file.store,
        slug: SLUG,
        now: () => '2026-03-02T10:00:00.000Z',
        warn: (error) => {
          throw error;
        },
        async dispatch(fn: (engine: DispatchEngine) => Promise<void>) {
          await fn(
            createDispatchEngine({
              store: file.store,
              slug: slug(SLUG),
              dial: undefined,
              drivers: dispatchDrivers(slug(SLUG), file.store, composer.composer),
              connections: () => dispatchSettings.connections(file.store),
              expireDays: 7,
            }),
          );
        },
      },
      {
        call: {
          sessionId,
          contactId: 'ct_0123456789abcdef01234567',
          outcome: { kind: 'message_taken', messageId: 'm1', why: 'no_fit' },
          message: { callerName: 'Robin Vale' },
        },
        note: NOTE,
        states,
      },
    );

  it('holds a draft contact with the address and a draft email asking for the page, and sends nothing', async () => {
    expect(await ask()).toEqual({ contact: true, email: true });
    const [row] = await listRows(file.store.installMemory!, file.store.receptionistId);
    expect(row?.state).toBe('waiting');
    expect(row?.proposal.untrusted.emails).toEqual(['robin@leadfarm.example']);

    expect(composer.composed).toHaveLength(1);
    expect(composer.composed[0]).toMatchObject({ to: 'robin@leadfarm.example', subject: SELLER_ONE_PAGER_SUBJECT });
    expect(composer.composed[0]?.text).toMatch(/^Hi Robin Vale,/);
    expect(composer.composed[0]?.text).toMatch(/cannot promise a reply/);
    const source = await file.store.get<{ source: string }>('select source from dispatches');
    expect(source?.source).toBe(SELLER_ONE_PAGER_SOURCE);

    // The same call asked again holds no second draft.
    await ask();
    expect(composer.composed).toHaveLength(1);
  });

  it('asks nothing of a call that was not with a seller or a partner, or when the operator switched it off', async () => {
    expect(await ask({ seller: { ...SELLER, kept: 0 } })).toEqual({ contact: false, email: false });
    const { document } = await readSettings(file.store);
    await file.store.run('update settings set document = ?', [
      JSON.stringify({ ...document, house_rules: { ask_one_pager: false } }),
    ]);
    expect(await ask()).toEqual({ contact: false, email: false });
    expect(composer.composed).toEqual([]);
  });

  it('sends the draft by itself only with one_pager_auto_send on', async () => {
    await ask();
    const drafts = await callOnePagerDrafts(file.store);
    expect(drafts).toHaveLength(1);
    const approved: string[] = [];
    const approve = async (id: string) => {
      approved.push(id);
      return { ok: true };
    };
    expect(await autoSendCallOnePagers(file.store, approve)).toBe(0);
    const { document } = await readSettings(file.store);
    await file.store.run('update settings set document = ?', [
      JSON.stringify({ ...document, house_rules: { one_pager_auto_send: true } }),
    ]);
    expect(await autoSendCallOnePagers(file.store, approve)).toBe(1);
    expect(approved).toEqual(drafts);
  });
});
