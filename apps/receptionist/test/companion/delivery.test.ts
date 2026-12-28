// S18.21–S18.23 (s18-private-notes, PANT-3349): a note goes to the live view always, to the verified Slack DM
// exactly once, and nowhere else. Slack failing leaves it in the live view, not delivered. A push to the
// operator's devices carries "new note" only, never the note. Stand-in Slack and push service, placeholder ids.
import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from '../../src/adapters/push/webpush.js';
import { createEventBus } from '../../src/events/bus.js';
import type { CompanionEvent } from '../../src/events/types.js';
import { setUiSessionPush } from '../../src/home/token.js';
import { createNoteDelivery } from '../../src/meetings/companion/delivery.js';
import type { KeptNote } from '../../src/meetings/companion/notice.js';
import { setNoteDestination, verifyNoteDestination } from '../../src/meetings/companion/slack-destination.js';
import { type PushService, startPushService } from '../../src/push/service.js';
import { initialised, signIn, uiServer } from '../control/ui/support.js';
import { createFakePushService } from '../support/fake-push.js';
import { fakeSlack, memorySecrets, OPERATOR, OPERATOR_DM } from './fake-slack.js';

const SLUG = 'studio';
const MEETING = 'mtg-0001';
const CODE = '731905';
const SECRET_TEXT = 'The guest said the budget is 40k <b>firm</b>';

const note = (id = 'n1'): KeptNote => ({
  id,
  kind: 'fact',
  text: SECRET_TEXT,
  sources: [{ kind: 'transcript', ref: 'line-3', text: 'the budget is 40k' }],
  atMs: 0,
});

let service: PushService | undefined;
afterEach(() => {
  service?.close();
  service = undefined;
});

async function rig(opts: { verified?: boolean; push?: PushService } = {}) {
  const slack = fakeSlack();
  const secrets = memorySecrets();
  const bus = createEventBus({ clock: { now: () => Date.now() } });
  const events: CompanionEvent[] = [];
  bus.subscribeCompanion({ scopeId: SLUG }, (e) => events.push(e));
  if (opts.verified !== false) {
    const deps = { secrets, slack: async () => slack, now: () => 1_000, code: () => CODE };
    expect((await setNoteDestination(deps, SLUG, OPERATOR)).ok).toBe(true);
    expect((await verifyNoteDestination(deps, SLUG, CODE)).ok).toBe(true);
    slack.posted.length = 0; // the code message
  }
  const warned: Record<string, unknown>[] = [];
  const delivery = createNoteDelivery({
    bus,
    secrets,
    slack: async () => slack,
    link: (slug, id) => `https://operator.example/ui/live/${id}?slug=${slug}`,
    push:
      opts.push === undefined
        ? undefined
        : (slug, id) => opts.push?.notifier.notify('companion', id, slug) ?? Promise.resolve(),
    warn: (fields, message) => warned.push({ ...fields, message }),
  });
  const states = () =>
    events.flatMap((e) => (e.type === 'companion.state' && e.data.step === 'delivery' ? [e.data] : []));
  return { slack, secrets, delivery, events, states, warned };
}

describe('S18.21: a verified DM gets exactly one message per note', () => {
  it('sends the note once, to the DM, and the live view shows it delivered', async () => {
    const { slack, delivery, states } = await rig();
    expect(await delivery.deliver(SLUG, MEETING, note(), 'full_note')).toBe('delivered');
    expect(slack.posted).toHaveLength(1);
    expect(slack.posted[0]?.channel).toBe(OPERATOR_DM);
    expect(slack.posted[0]?.text).toContain('budget is 40k');
    expect(states()).toEqual([{ step: 'delivery', noteId: 'n1', state: 'delivered' }]);
  });

  it('under link_only sends "new note" and the link, without the note', async () => {
    const { slack, delivery } = await rig();
    expect(await delivery.deliver(SLUG, MEETING, note(), 'link_only')).toBe('delivered');
    expect(slack.posted).toHaveLength(1);
    expect(slack.posted[0]?.text).toMatch(/^New note/);
    expect(slack.posted[0]?.text).toContain(`/ui/live/${MEETING}`);
    expect(slack.posted[0]?.text).not.toContain('budget');
  });
});

describe('S18.22: Slack failing leaves the note in the live view only', () => {
  it('marks it not delivered and sends it nowhere else', async () => {
    const { slack, delivery, states, warned } = await rig();
    slack.fail = true;
    expect(await delivery.deliver(SLUG, MEETING, note(), 'full_note')).toBe('not_delivered');
    expect(slack.posted).toEqual([]);
    expect(states()).toEqual([{ step: 'delivery', noteId: 'n1', state: 'not_delivered', reason: 'slack_failed' }]);
    expect(JSON.stringify(warned)).not.toContain('budget');
  });

  it('without a verified DM the note waits in the live view and nothing is posted', async () => {
    const { slack, delivery, states } = await rig({ verified: false });
    expect(await delivery.deliver(SLUG, MEETING, note(), 'full_note')).toBe('waiting');
    expect(slack.posted).toEqual([]);
    expect(states()).toEqual([{ step: 'delivery', noteId: 'n1', state: 'waiting', reason: 'no_destination' }]);
  });

  it('refuses a DM that Slack no longer reports as the verified person', async () => {
    const { slack, delivery, states } = await rig();
    slack.conversationInfo = async () => ({ isIm: false, isMpim: true, isChannel: false });
    expect(await delivery.deliver(SLUG, MEETING, note(), 'full_note')).toBe('not_delivered');
    expect(slack.posted).toEqual([]);
    expect(states()[0]).toMatchObject({ state: 'not_delivered', reason: 'not_dm' });
  });
});

describe('S18.23: the push says "new note" and holds no note text', () => {
  it('sends {kind: companion, id} only', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const session = await signIn(server, home);
    const pushes = createFakePushService();
    expect(setUiSessionPush(home, session.id, pushes.subscribe())).toBe(true);
    const vapid = generateVapidKeys();
    service = startPushService({
      home,
      bus: createEventBus({ clock: { now: () => Date.now() } }),
      vapid: async () => vapid,
      fetch: pushes.fetch,
      warn: () => {},
    });
    const { delivery } = await rig({ push: service });
    await delivery.deliver(SLUG, MEETING, note(), 'full_note');
    await service.notifier.settled();
    expect(pushes.sent).toHaveLength(1);
    const [sent] = pushes.sent;
    if (sent === undefined) throw new Error('no push');
    const body = pushes.decrypt(sent);
    expect(body).toEqual({ kind: 'companion', id: MEETING });
    expect(JSON.stringify(body)).not.toContain('budget');
    expect(JSON.stringify(body)).not.toContain(OPERATOR);
  });
});
