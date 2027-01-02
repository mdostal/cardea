// PANT-4920: `contact_check.gigradar` asks GigRadar's `check_contact` and tells it a wait or a no with
// `hold_contact`. A fake MCP client answers GigRadar's shapes. Example addresses only.
import { describe, expect, it, vi } from 'vitest';
import {
  contactCheckGigRadar,
  GIGRADAR_CHECK_TOOL,
  GIGRADAR_HOLD_TOOL,
  gigRadarContactCheck,
} from '../../../src/adapters/contact-check/gigradar.js';
import { createNoneContactCheck } from '../../../src/adapters/contact-check/none.js';
import {
  askContactCheck,
  contactKeyOfAddress,
  recordContactHold,
  UNREACHABLE_CONTACT_CHECK,
} from '../../../src/contracts/contact-check.js';

type Answer = unknown | { error: string } | 'never' | 'throw';

/** A fake GigRadar: `answers[tool]` is a list answered in turn (the last one repeats). */
function fakeGigRadar(answers: Record<string, Answer[]>) {
  const asked: { tool: string; args: Record<string, unknown> }[] = [];
  const close = vi.fn(async () => {});
  const callTool = vi.fn(async (tool: string, args: Record<string, unknown>) => {
    asked.push({ tool, args });
    const list = answers[tool] ?? [];
    const reply = list.length > 1 ? list.shift() : list[0];
    if (reply === 'never') return new Promise<never>(() => undefined);
    if (reply === 'throw') throw new Error('private child error');
    if (typeof reply === 'object' && reply !== null && 'error' in reply)
      return { isError: true, text: String(reply.error) };
    return { isError: false, text: JSON.stringify(reply) };
  });
  return { check: gigRadarContactCheck(async () => ({ callTool, close })), asked, close };
}

const who = { email: 'sam@example.com' };

describe('PANT-4920: asking GigRadar before a first message', () => {
  it('passes only the key and reads free, hold and taken', async () => {
    const free = fakeGigRadar({ [GIGRADAR_CHECK_TOOL]: [{ known: false, state: 'free', until: null }] });
    expect(await askContactCheck(free.check, who)).toEqual({ state: 'free', until: null });
    expect(free.asked).toEqual([{ tool: GIGRADAR_CHECK_TOOL, args: { email: 'sam@example.com' } }]);
    expect(free.close).toHaveBeenCalled();

    const hold = fakeGigRadar({
      [GIGRADAR_CHECK_TOOL]: [{ known: true, personId: 7, state: 'hold', until: '2027-02-01T09:00:00+01:00' }],
    });
    expect(await askContactCheck(hold.check, { profileLink: 'https://www.linkedin.com/in/sam-example' })).toEqual({
      state: 'hold',
      until: '2027-02-01T09:00:00+01:00',
    });
    expect(hold.asked[0]?.args).toEqual({ profileLink: 'https://www.linkedin.com/in/sam-example' });

    const taken = fakeGigRadar({ [GIGRADAR_CHECK_TOOL]: [{ known: true, personId: 7, state: 'taken', until: null }] });
    expect(await askContactCheck(taken.check, who)).toEqual({ state: 'taken', until: null });
  });

  it('reads an error, a throw, a malformed reply or silence as unreachable, never free', async () => {
    for (const reply of [{ error: 'boom' }, 'throw', { state: 'maybe' }, 'never'] as Answer[]) {
      const gig = fakeGigRadar({ [GIGRADAR_CHECK_TOOL]: [reply] });
      expect(await askContactCheck(gig.check, who, 50)).toEqual({ state: 'unreachable' });
    }
    const down = gigRadarContactCheck(async () => {
      throw new Error('spawn failed');
    });
    expect(await askContactCheck(down, who)).toEqual({ state: 'unreachable' });
    expect(await askContactCheck(UNREACHABLE_CONTACT_CHECK, who)).toEqual({ state: 'unreachable' });
  });

  it('tells GigRadar a no and a wait by its person id, as the owner’s answer', async () => {
    const gig = fakeGigRadar({
      [GIGRADAR_CHECK_TOOL]: [{ known: true, personId: 7, state: 'free', until: null }],
      [GIGRADAR_HOLD_TOOL]: [{ personId: 7, state: 'taken', until: null }],
    });
    expect(await recordContactHold(gig.check, who, { what: 'no' })).toBe('recorded');
    expect(gig.asked.at(-1)).toEqual({ tool: GIGRADAR_HOLD_TOOL, args: { personId: 7, what: 'no' } });
    expect(await recordContactHold(gig.check, who, { what: 'wait', until: '2027-03-01' })).toBe('recorded');
    expect(gig.asked.at(-1)).toEqual({
      tool: GIGRADAR_HOLD_TOOL,
      args: { personId: 7, what: 'wait', until: '2027-03-01' },
    });
  });

  it('says unknown_person when GigRadar has no record, and unreachable when it is down', async () => {
    const unknown = fakeGigRadar({ [GIGRADAR_CHECK_TOOL]: [{ known: false, state: 'free', until: null }] });
    expect(await recordContactHold(unknown.check, who, { what: 'no' })).toBe('unknown_person');
    expect(unknown.asked.map((a) => a.tool)).toEqual([GIGRADAR_CHECK_TOOL]);
    const down = fakeGigRadar({ [GIGRADAR_CHECK_TOOL]: ['throw'] });
    expect(await recordContactHold(down.check, who, { what: 'no' })).toBe('unreachable');
  });

  it('counts a refused wait as kept only when the person is held anyway', async () => {
    const longer = fakeGigRadar({
      [GIGRADAR_CHECK_TOOL]: [
        { known: true, personId: 7, state: 'hold', until: '2027-04-01T09:00:00Z' },
        { known: true, personId: 7, state: 'hold', until: '2027-04-01T09:00:00Z' },
      ],
      [GIGRADAR_HOLD_TOOL]: [{ error: 'A longer wait already stands.' }],
    });
    expect(await recordContactHold(longer.check, who, { what: 'wait', until: '2027-03-01' })).toBe('recorded');
    const refused = fakeGigRadar({
      [GIGRADAR_CHECK_TOOL]: [{ known: true, personId: 7, state: 'free', until: null }],
      [GIGRADAR_HOLD_TOOL]: [{ error: 'no' }],
    });
    expect(await recordContactHold(refused.check, who, { what: 'no' })).toBe('unreachable');
  });

  it('keeps its settings to an absolute checkout and an optional agent', () => {
    expect(contactCheckGigRadar.settingsSchema.safeParse({ gigradar_dir: '/opt/example/gigradar' }).success).toBe(true);
    expect(contactCheckGigRadar.settingsSchema.safeParse({ gigradar_dir: 'relative/gigradar' }).success).toBe(false);
    expect(contactCheckGigRadar.secrets).toEqual([]);
  });
});

describe('PANT-4920: the keys a dispatch address gives, and the default check', () => {
  it('asks by email or profile link, never by phone', () => {
    expect(contactKeyOfAddress('Sam@Example.com')).toEqual({ email: 'sam@example.com' });
    expect(contactKeyOfAddress('https://www.linkedin.com/in/sam-example')).toEqual({
      profileLink: 'https://www.linkedin.com/in/sam-example',
    });
    expect(contactKeyOfAddress('+15550100')).toBeUndefined();
  });

  it('contact_check.none lets everyone through', async () => {
    const none = createNoneContactCheck();
    expect(await askContactCheck(none, who)).toEqual({ state: 'free', until: null });
    expect(await recordContactHold(none, who, { what: 'no' })).toBe('recorded');
  });
});
