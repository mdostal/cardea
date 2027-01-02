// PANT-4260: a receptionist answers for a company or for a person. Personal is a choice of its own, changed in both
// directions with nothing lost, and callers never hear the word. Invented names only.
import { describe, expect, it } from 'vitest';
import { gapsOf } from '../../src/intake/checklist.js';
import { DEFAULT_MEETING_OPENING_LINE, renderOpeningLine } from '../../src/meetings/behaviour/lines.js';
import { brandField } from '../../src/operations/ops/fields.js';
import { defaultGreeting, parseScreeningConfig, personAnswerOf, renderGreeting } from '../../src/screening/config.js';
import { operatorBlockText } from '../../src/screening/rules-text.js';
import { asBrand, isPersonal, personalBrand, SOMEBODY, spokenName } from '../../src/store/answers-for.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { screeningBlock } from '../../src/wizard/steps/screening.js';
import { SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';
import { baseInput } from '../screening/fixtures.js';
import { type SettingsHome, settingsHome } from './helpers.js';

describe('the written form', () => {
  it.each([
    ['personal', 'Personal', SOMEBODY],
    ['PERSONAL:  Ann Example ', 'Personal: Ann Example', 'Ann Example'],
    ['Example Studio', 'Example Studio', 'Example Studio'],
    ['Personal Training Example', 'Personal Training Example', 'Personal Training Example'],
  ])('%s is kept as %s', (typed, kept, spoken) => {
    expect(brandField.parse(typed)).toBe(kept);
    expect(asBrand(kept)).toBe(kept);
    expect(spokenName(kept)).toBe(spoken);
  });

  it('is a person only for the choice itself', () => {
    expect(isPersonal('Personal Training Example')).toBe(false);
    expect(isPersonal(personalBrand())).toBe(true);
  });
});

/** The setup the stored block gives a call. */
const setupOf = (brand: string) => {
  const { version: _version, ...block } = screeningBlock({}, brand);
  return parseScreeningConfig(block as never);
};

describe('what callers hear', () => {
  it('says the name of the person, never Personal', () => {
    const setup = setupOf('Personal: Ann Example');
    expect(setup.greeting).toBe('Hello, you have reached Ann Example. Who am I speaking with?');
    expect(setup.personal).toBe(true);
  });

  it('leaves the name out for somebody who gave none', () => {
    expect(defaultGreeting(SOMEBODY, 'Robin')).toBe('Hello, this is Robin. Who am I speaking with?');
    expect(renderGreeting('Hi, {name} here from {answers_for}. How can I help?', SOMEBODY, 'Robin')).toBe(
      'Hi, Robin here. How can I help?',
    );
    expect(renderOpeningLine(DEFAULT_MEETING_OPENING_LINE, { receptionistName: 'Robin', answersFor: SOMEBODY })).toBe(
      'Hello, this is Robin.',
    );
    expect(personAnswerOf({ receptionistName: SOMEBODY, assistantName: 'Robin' })).toBe(
      "No, I'm not a person. I'm Robin, an AI assistant taking calls for somebody. How can I help?",
    );
  });

  it('tells the model that it answers for a person', () => {
    const text = (brand: string) => operatorBlockText(setupOf(brand));
    expect(text('Personal: Ann Example')).toContain('one person, not a company');
    expect(text('Example Studio')).not.toContain('one person, not a company');
  });
});

it('the setup interview asks a person nothing about a company', () => {
  const list = (value?: string) =>
    ({
      company: value === undefined ? {} : { company_name: { state: 'known', value } },
      receptionists: [],
      dropped: [],
      asked: {},
      agreed: {},
    }) as never;
  const items = (value?: string) => gapsOf(list(value)).map(({ item }) => item);
  expect(items()).toEqual(expect.arrayContaining(['business', 'people', 'callers']));
  expect(items('Personal: Ann Example')).not.toEqual(expect.arrayContaining(['business']));
  expect(items('Personal: Ann Example')).not.toEqual(expect.arrayContaining(['people']));
  expect(items('Personal: Ann Example')).toContain('callers');
});

const COMPANY = 'Studio Example';

async function home(): Promise<SettingsHome> {
  const h = await settingsHome();
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening, receptionistName: COMPANY });
  return h;
}

async function brandOf(h: SettingsHome): Promise<string | undefined> {
  const store = await openSystemStore(h.home);
  try {
    return (await store.listReceptionists()).find((row) => row.slug === 'studio')?.brand;
  } finally {
    await store.close();
  }
}

describe('receptionist.answers_for', () => {
  it('waits for a person, then changes it, and back again with everything else as it was', async () => {
    const h = await home();
    const server = uiServer(h.home);
    const { token } = await signIn(server, h.home);
    const auth = { authorization: `Bearer ${token}` };
    const change = async (payload: object) => {
      const asked = await server.inject({
        method: 'POST',
        url: '/api/v1/operations/receptionist.answers_for',
        headers: auth,
        payload: { slug: 'studio', ...payload },
      });
      expect(asked.statusCode, asked.body).toBe(202);
      const id = asked.json().data.pending_approval.id as string;
      return async () => {
        const done = await server.inject({
          method: 'POST',
          url: '/api/v1/ui/approval',
          headers: { ...SAME_ORIGIN, ...auth },
          payload: { id, decision: 'approve' },
        });
        expect(done.statusCode, done.body).toBe(200);
      };
    };
    const settings = async () => {
      const shown = await h.service.showSettings(h.home, 'studio' as never);
      if (!shown.ok) throw new Error(shown.reason);
      return shown.settings;
    };
    const before = await brandOf(h);
    await (await change({ name: COMPANY }))();
    const first = await settings();

    const approve = await change({ personal: true, name: 'Ann Example' });
    expect(await brandOf(h)).toBe(COMPANY);
    await approve();
    expect(before).toBeDefined();
    expect(await brandOf(h)).toBe('Personal: Ann Example');

    await (await change({ personal: true }))();
    expect(await brandOf(h)).toBe('Personal');

    await (await change({ name: COMPANY }))();
    expect(await brandOf(h)).toBe(COMPANY);
    expect(await settings()).toEqual(first);
  });
});
