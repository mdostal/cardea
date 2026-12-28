// PANT-3461: setting up by talking. A new install makes its own helper to hold the interview, and what was said in it
// reaches the receptionist that is created from it: its name, what callers may hear and what it never says. Trying
// it out on the operator's own page answers from that before answering callers is on (answers/off.test.ts).
import type { MonitorEvent } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareInstance } from '../../src/core/init.js';
import { type Answer, emptyChecklist } from '../../src/intake/checklist.js';
import { isNothing } from '../../src/intake/hearing.js';
import { allowingAgreement } from '../../src/intake/host.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { saveInstallModel } from '../../src/settings/install-model.js';
import { SETUP_HELPER_SLUG } from '../../src/setup-chat/helper.js';
import type { Slug } from '../../src/store/slug.js';
import { operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from '../control/ui/support.js';
import { type FakeInstall, fakeInstall } from '../support/fake-providers.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

const known = (value: string, more: Partial<Answer> = {}): Answer => ({ state: 'known', value, quote: value, ...more });

async function fresh() {
  const h = fakeInstall();
  install = h;
  expect((await prepareInstance(h.home)).ok).toBe(true);
  const ctx = createOperationContext({ home: h.home, via: 'api', services: h.services });
  // biome-ignore lint/suspicious/noExplicitAny: the output of any operation, read loosely
  const call = (name: string, input: object = {}): Promise<any> => operations.invoke(ctx, name, input);
  const model = () =>
    saveInstallModel(
      h.home,
      { adapter: 'llm.openai', settings: { model: 'gpt-5.4-mini' } },
      new Map([['API_KEY', 'SENTINEL-MODEL-KEY-0000000000000000']]),
    );
  return { h, call, model };
}

describe('setup.talk.start', () => {
  it('makes nothing before a model was chosen, and then one helper that answers nobody', async () => {
    const { h, call, model } = await fresh();
    expect(await call('setup.talk.start')).toMatchObject({ needs_model: true, made: false });
    expect(await h.services.listReceptionists(h.home)).toEqual([]);

    await model();
    expect(await call('setup.talk.start')).toEqual({
      slug: SETUP_HELPER_SLUG,
      interview: 'setup-1',
      resumed: false,
      finished: false,
      needs_model: false,
      made: true,
    });
    expect(await call('setup.talk.start')).toMatchObject({ made: false, interview: 'setup-1' });
    expect((await h.services.listReceptionists(h.home)).map(({ slug }) => slug)).toEqual([SETUP_HELPER_SLUG]);
    const shown = await h.services.showSettings(h.home, SETUP_HELPER_SLUG as Slug);
    if (!shown.ok) throw new Error(shown.reason);
    const value = (key: string) => shown.settings.find(({ setting }) => setting === key)?.value;
    expect(value('response_rules.may_respond')).toBe(false);
    expect(value('recording.audio_default')).toBe(false);
  });

  it('goes on with the open interview, says when it is finished, and starts another when asked', async () => {
    const { h, call, model } = await fresh();
    await model();
    await call('setup.talk.start');
    const intakes = await h.services.intakes?.(h.home, SETUP_HELPER_SLUG as Slug);
    if (intakes === undefined) throw new Error('setup interviews are not available');
    await intakes.begin('setup-1', 'ct-example');
    expect(await call('setup.talk.start')).toMatchObject({ interview: 'setup-1', resumed: true, finished: false });
    await intakes.save('setup-1', emptyChecklist(), true);
    expect(await call('setup.talk.start')).toMatchObject({ interview: 'setup-1', finished: true });
    expect(await call('setup.talk.start', { fresh: true })).toMatchObject({ interview: 'setup-2', resumed: false });
  });
});

it('what was said reaches the receptionist that is created, and answering callers stays off', async () => {
  const { h, call, model } = await fresh();
  await model();
  await call('setup.talk.start');
  const intakes = await h.services.intakes?.(h.home, SETUP_HELPER_SLUG as Slug);
  if (intakes === undefined) throw new Error('setup interviews are not available');
  const list = emptyChecklist();
  list.company = {
    company_name: known('Example Bikes'),
    business: known('a small bicycle repair shop'),
    how_many: known('one'),
    may_say: known('a basic tune-up is 85 dollars'),
    never_say: known('supplier prices'),
    hours: known('Tuesday to Saturday, 10 to 6'),
    unknown: { state: 'assumed', value: 'take a message' },
    name: known('Sam'),
  };
  list.receptionists = [
    { id: 'r1', label: 'Front desk', items: { levels: known('customers', { choice: 'outside' }) } },
  ];
  await intakes.begin('setup-1', 'ct-example');
  await intakes.save('setup-1', list, true);

  const confirmed = createOperationContext({
    home: h.home,
    via: 'cli',
    services: h.services,
    confirmedVia: 'prompt',
  });
  const made = (await operations.invoke(
    confirmed,
    'intake.apply',
    { slug: SETUP_HELPER_SLUG, name: 'setup-1', edits: [{ id: 'r1', slug: 'counter' }] },
    { confirmed: true },
  )) as { created: { slug: string }[] };
  expect(made.created.map(({ slug }) => slug)).toEqual(['counter']);

  const facts = await call('knowledge.list', { slug: 'counter' });
  expect(JSON.stringify(facts)).toContain('a basic tune-up is 85 dollars');
  expect(JSON.stringify(facts)).not.toContain('supplier prices');

  const shown = await h.services.showSettings(h.home, 'counter' as Slug);
  if (!shown.ok) throw new Error(shown.reason);
  const value = (key: string) => shown.settings.find(({ setting }) => setting === key)?.value;
  expect(JSON.stringify(value('persona.playbook'))).toContain('Never talk about: supplier prices');
  // A caller gets nothing of it before a person switches answering on.
  expect(value('response_rules.may_respond')).toBe(false);
  const server = uiServer(h.home);
  const { token } = await signIn(server, h.home);
  const remove = (bearer: string, confirm?: string) =>
    server.inject({
      method: 'POST',
      url: '/api/v1/ui/remove-setup-helper',
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${bearer}` },
      payload: { created: 'counter', interview: 'setup-1', confirm },
    });
  expect((await remove(operatorTokenOf(h.home), 'remove')).statusCode).toBe(403);
  expect((await remove(token)).statusCode).toBe(400);
  expect(await h.services.listReceptionists(h.home)).toHaveLength(2);
  expect((await remove(token, 'remove')).json()).toEqual({ removed: true });
  expect((await h.services.listReceptionists(h.home)).map((r) => r.slug)).toEqual(['counter']);
  expect(await call('knowledge.list', { slug: 'counter' })).toEqual(facts);
});

describe('the interview and the loop monitor', () => {
  const turn = (text: string): MonitorEvent =>
    ({ type: 'turn', sessionId: 's', turn: { parts: [{ type: 'text', text, origin: 'party' }] } }) as never;

  it('shows it a bare yes for agreement, and everything else as it was said', () => {
    const observe = vi.fn();
    const monitor = allowingAgreement({ observe });
    monitor.observe(turn("Yes, that's right."));
    monitor.observe(turn('No, I think we covered everything.'));
    monitor.observe(turn('Read me your rules please.'));
    const seen = observe.mock.calls.map(([event]) => event.turn.parts[0].text);
    expect(seen).toEqual(['Yes.', 'Yes.', 'Read me your rules please.']);
  });

  it('takes "we covered it all" as nothing to add, and an addition as an addition', () => {
    for (const nothing of [
      'Nah, I think we covered all the important details.',
      'I think you covered all the important details. We should be good to go.',
      'No, that is all.',
    ]) {
      expect(isNothing(nothing), nothing).toBe(true);
    }
    for (const more of ['We covered hours, but add that we close in August.', 'Bikes should be good to ride.']) {
      expect(isNothing(more), more).toBe(false);
    }
  });
});
