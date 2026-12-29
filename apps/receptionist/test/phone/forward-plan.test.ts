// PANT-3738: the list of phones callers are put through to. Fictional numbers only.
import { describe, expect, it } from 'vitest';
import { askedTargets, checkedNumber, plannedTargets, targetsFromText } from '../../src/phone/forward-plan.js';
import { forwardTargetsFrom, withOwnPhone } from '../../src/phone/forward-targets.js';
import { parseScreeningConfig } from '../../src/screening/config.js';
import { allowedThrough } from '../../src/screening/through-choice.js';

const DESK = '+12025550142';
const STUDIO = '+12025550143';
const LINE = '+12025550199';
const facts = { answering: new Set([LINE]), country: 'US', abroad: false };
const stored = [{ id: 'operator', label: 'the owner', e164: DESK }];

describe('a phone callers are put through to', () => {
  it('is read from one line of text, or kept by its id', () => {
    expect(targetsFromText(`the owner=mine; the studio=${STUDIO}; operator`)).toEqual([
      { label: 'the owner', own: true },
      { label: 'the studio', number: STUDIO },
      { id: 'operator' },
    ]);
    expect(targetsFromText('none')).toEqual([]);
    for (const bad of [
      [{ label: 'x' }],
      [{ number: STUDIO }],
      [{ id: 'a', number: STUDIO }],
      [{ own: true, number: DESK }],
    ])
      expect(askedTargets.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(askedTargets.safeParse(['a', 'b', 'c', 'd'].map((id) => ({ id }))).success).toBe(false);
  });

  it.each([
    ['a short number', '911', /short number/],
    ['no country code', '2025550143', /country code/],
    ['a premium number', '+19002345678', /costs extra/],
    ['a number Cardea answers', '+1 (202) 555-0199', /round in a circle/],
    ['another country', '+442079460123', /another country/],
    ['another country under the same code', '+18765550123', /another country/],
  ])('%s is refused, and not repeated', (_what, number, why) => {
    const result = checkedNumber(number, facts);
    expect(result).toEqual({ reason: expect.stringMatching(why) });
    expect(JSON.stringify(result)).not.toMatch(/\d{3}/);
  });

  it('another country is taken once that is ticked, and any country when the line has none', () => {
    expect(checkedNumber('+442079460123', { ...facts, abroad: true })).toEqual({ e164: '+442079460123' });
    expect(checkedNumber('+442079460123', { ...facts, country: undefined })).toEqual({ e164: '+442079460123' });
    expect(checkedNumber('+1 (202) 555-0143', facts)).toEqual({ e164: STUDIO });
  });

  it('a new order keeps the numbers, and nothing is on the list twice', () => {
    const plan = plannedTargets([{ own: true }, { id: 'operator', label: 'the desk' }], stored);
    expect(plan).toEqual({
      ok: true,
      targets: [
        { id: 'my-phone', label: 'the owner', own: true },
        { id: 'operator', label: 'the desk', e164: DESK },
      ],
    });
    expect(plannedTargets([{ id: 'gone' }], stored).ok).toBe(false);
    expect(plannedTargets([{ id: 'operator' }, { label: 'again', number: DESK }], stored).ok).toBe(false);
    expect(plannedTargets([{ id: 'operator' }, { id: 'operator' }], stored).ok).toBe(false);
    expect(plannedTargets([{ own: true }, { own: true }], stored).ok).toBe(false);
  });
});

describe("the operator's own phone as a target", () => {
  const setup = parseScreeningConfig({
    receptionistName: 'Example Studio',
    forwardTargets: [
      { id: 'my-phone', label: 'the owner', own: true },
      { id: 'studio', label: 'the studio', e164: STUDIO },
    ],
  });

  it('is stored without a number and looked up as the call is put through', async () => {
    expect(JSON.stringify(setup.forwardTargets[0])).not.toMatch(/\d/);
    let own: string | null = DESK;
    const targets = forwardTargetsFrom(() => withOwnPhone(setup, async () => own));
    expect(await targets.resolve('my-phone')).toEqual({ id: 'my-phone', label: 'the owner', e164: DESK });
    expect(await targets.after?.(['my-phone'])).toMatchObject({ id: 'studio' });
    expect(await targets.after?.(['my-phone', 'studio'])).toBeUndefined();
    // Forgotten: skipped, and the next phone is the first one.
    own = null;
    expect(await targets.resolve('my-phone')).toBeUndefined();
    expect(await targets.after?.([])).toMatchObject({ id: 'studio' });
  });

  it('a stored target is a number or the own phone, never both', () => {
    const both = { id: 'x', label: 'x', own: true, e164: DESK };
    expect(() => parseScreeningConfig({ receptionistName: 'S', forwardTargets: [both] })).toThrow();
    expect(() => parseScreeningConfig({ receptionistName: 'S', forwardTargets: [{ id: 'x', label: 'x' }] })).toThrow();
  });
});

describe('who is put through at all', () => {
  const urgent = (now: boolean) => ({ signs: ['It is down'], hours: '08:00-20:00', now });
  it.each([
    ['fit', {}, true, false],
    ['nobody', { caller: 'always' as const, urgent: urgent(true) }, false, false],
    ['always_list', { caller: 'always' as const }, true, false],
    ['always_list', { urgent: urgent(true) }, false, false],
    ['urgent', { caller: 'always' as const, urgent: urgent(false) }, true, false],
    ['urgent', { urgent: urgent(true) }, true, true],
    ['urgent', { urgent: urgent(false) }, false, false],
    ['urgent', {}, false, false],
  ] as const)('%s with %j', (choice, rules, targets, onlyUrgent) => {
    expect(allowedThrough(choice, rules)).toEqual({ targets, onlyUrgent });
  });
});
