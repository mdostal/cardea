// S18.20 (s18-private-notes, PANT-3349): notes go to a direct message with one Slack user. A channel, a group DM
// or a DM with somebody other than the verified user is refused when it is set, and nothing is sent there. A DM
// counts once the code sent to it is typed back. Stand-in Slack, placeholder ids.
import { describe, expect, it } from 'vitest';
import {
  NOTE_CODE_ATTEMPTS,
  NOTE_CODE_TTL_MS,
  noteDestinationState,
  setNoteDestination,
  verifiedNoteDm,
  verifyNoteDestination,
  clearNoteDestination,
} from '../../src/meetings/companion/slack-destination.js';
import {
  CHANNEL,
  COLLEAGUE,
  COLLEAGUE_DM,
  fakeSlack,
  GROUP,
  GROUP_DM,
  memorySecrets,
  OPERATOR,
  OPERATOR_DM,
} from './fake-slack.js';

const SLUG = 'front-desk';
const CODE = '204816';

function rig() {
  const slack = fakeSlack();
  const secrets = memorySecrets();
  let now = 1_000_000;
  const deps = { secrets, slack: async () => slack, now: () => now, code: () => CODE };
  return { slack, secrets, deps, later: (ms: number) => (now += ms) };
}

describe('S18.20: a note destination is a verified DM with one person', () => {
  it.each([
    ['a channel', CHANNEL, 'channel'],
    ['a private group', GROUP, 'group'],
    ['a group DM', GROUP_DM, 'not_dm'],
  ])('refuses %s and sends nothing there', async (_what, id, refusal) => {
    const { slack, secrets, deps } = rig();
    const result = await setNoteDestination(deps, SLUG, id);
    expect(result).toMatchObject({ ok: false, refusal });
    expect(slack.posted).toEqual([]);
    expect(secrets.values.size).toBe(0);
    expect(await noteDestinationState(deps, SLUG)).toEqual({ state: 'none' });
  });

  it('refuses a DM with somebody other than the verified user, and sends nothing there', async () => {
    const { slack, deps } = rig();
    expect(await setNoteDestination(deps, SLUG, OPERATOR)).toMatchObject({ ok: true, channel: OPERATOR_DM });
    expect(await verifyNoteDestination(deps, SLUG, CODE)).toMatchObject({ ok: true, user: OPERATOR });
    slack.posted.length = 0;

    for (const other of [COLLEAGUE, COLLEAGUE_DM]) {
      expect(await setNoteDestination(deps, SLUG, other)).toMatchObject({ ok: false, refusal: 'other_user' });
    }
    expect(slack.posted).toEqual([]);
    expect(await verifiedNoteDm(deps.secrets, SLUG)).toMatchObject({ user: OPERATOR, channel: OPERATOR_DM });
  });

  it('sends the code to the DM only, and the DM counts once the code is typed back', async () => {
    const { slack, deps } = rig();
    const set = await setNoteDestination(deps, SLUG, OPERATOR_DM);
    expect(set).toMatchObject({ ok: true, user: OPERATOR, channel: OPERATOR_DM });
    expect(slack.posted).toHaveLength(1);
    expect(slack.posted[0]?.channel).toBe(OPERATOR_DM);
    expect(slack.posted[0]?.text).toContain(CODE);
    // Until the code is typed, no note goes there.
    expect(await verifiedNoteDm(deps.secrets, SLUG)).toBeUndefined();
    expect(await noteDestinationState(deps, SLUG)).toMatchObject({ state: 'pending', user: OPERATOR });

    expect(await verifyNoteDestination(deps, SLUG, '000000')).toMatchObject({ ok: false, refusal: 'wrong_code' });
    expect(await verifyNoteDestination(deps, SLUG, CODE)).toMatchObject({ ok: true, channel: OPERATOR_DM });
    expect(await noteDestinationState(deps, SLUG)).toEqual({ state: 'verified', user: OPERATOR, channel: OPERATOR_DM });
  });

  it('keeps no code in clear, and drops it after too many wrong tries or when it runs out', async () => {
    const { secrets, deps, later } = rig();
    await setNoteDestination(deps, SLUG, OPERATOR);
    expect([...secrets.values.values()].join(' ')).not.toContain(CODE);
    for (let i = 0; i < NOTE_CODE_ATTEMPTS; i++) await verifyNoteDestination(deps, SLUG, '111111');
    expect(await verifyNoteDestination(deps, SLUG, CODE)).toMatchObject({ ok: false, refusal: 'no_code' });

    await setNoteDestination(deps, SLUG, OPERATOR);
    later(NOTE_CODE_TTL_MS + 1);
    expect(await verifyNoteDestination(deps, SLUG, CODE)).toMatchObject({ ok: false, refusal: 'expired' });
    expect(await verifiedNoteDm(deps.secrets, SLUG)).toBeUndefined();
  });

  it('refuses without a Slack connection, and clearing leaves no destination', async () => {
    const { deps } = rig();
    const none = { ...deps, slack: async () => undefined };
    expect(await setNoteDestination(none, SLUG, OPERATOR)).toMatchObject({ ok: false, refusal: 'no_slack' });

    await setNoteDestination(deps, SLUG, OPERATOR);
    await verifyNoteDestination(deps, SLUG, CODE);
    expect(await clearNoteDestination(deps, SLUG)).toBe(true);
    expect(await noteDestinationState(deps, SLUG)).toEqual({ state: 'none' });
    // With the old one cleared, somebody else may be set and verified.
    expect(await setNoteDestination(deps, SLUG, COLLEAGUE)).toMatchObject({ ok: true, channel: COLLEAGUE_DM });
  });
});
