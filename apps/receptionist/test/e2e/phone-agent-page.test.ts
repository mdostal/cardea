// PANT-3646: what the "Who answers the phone" page reads and does, through the operations it calls, against the fake
// Retell server. The choices with their price and who hears the call come from the adapter; the voices and numbers come
// from the account; publishing keeps the voice and number chosen; going back to Cardea says what was removed at Retell.
// Fake keys and 555 numbers only; no number is bought.
import { appendFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { RETELL_FACTS, RETELL_ID } from '../../src/adapters/phone-agent/retell/settings.js';
import { localSecretsPath } from '../../src/adapters/secrets-local.js';
import { receptionistSettings } from '../../src/settings/service.js';
import { person } from '../operations/meetings-home.js';
import { slug as toSlug } from '../store/fixtures.js';
import { envName } from '../support/adapter-home.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import {
  FAKE_RETELL_KEY,
  FAKE_RETELL_NUMBER,
  type FakeRetell,
  retellFetchTo,
  startFakeRetell,
} from '../support/fake-retell.js';

const OTHER_NUMBER = '+13125550143';

let h: FakeInstall | undefined;
let retell: FakeRetell | undefined;
afterEach(async () => {
  await h?.close();
  await retell?.close();
  h = undefined;
  retell = undefined;
});

const json = async (install: FakeInstall, argv: string[], as: Parameters<FakeInstall['run']>[1] = person) => {
  const run = await install.run([...argv, '--json'], as);
  if (run.err !== '' || run.exitCode !== 0) throw new Error(`${argv.join(' ')}: ${run.err}`);
  const parsed = JSON.parse(run.out);
  return parsed.data ?? parsed;
};

it('offers Cardea and Retell with the adapter price, publishes with the chosen voice and number, and goes back', async () => {
  retell = await startFakeRetell({ numbers: [FAKE_RETELL_NUMBER, OTHER_NUMBER] });
  h = fakeInstall({ phoneAgentFetch: retellFetchTo(retell) });
  const install = h;
  await json(install, ['init', '--answers', install.answersFile(NO_PHONE)], {});

  // Before anything is chosen: both choices, Cardea's own runner, and no account to list.
  const before = await json(install, ['phone-agent', 'options', SLUG]);
  expect(before.adapter).toBeNull();
  expect(before.offers).toEqual([
    {
      adapter: RETELL_ID,
      title: expect.any(String),
      cents_per_minute: RETELL_FACTS.price.centsPerMinute,
      price_source: RETELL_FACTS.price.source,
      audio_goes_to: RETELL_FACTS.audioGoesTo,
      better: RETELL_FACTS.better,
      worse: RETELL_FACTS.worse,
      sign_up_url: RETELL_FACTS.signUpUrl,
    },
  ]);
  // This install has no phone line of its own yet, so Cardea's runner and its cost are unknown and the page says so.
  expect(before.cardea).toEqual({ runner: null, cost: null });
  expect(before.voices).toEqual([]);

  // Retell chosen (as the page asks it, approved), and its key typed in the key form.
  await json(install, ['settings', 'adapter', SLUG, 'phone_agent', RETELL_ID], { ...person, confirm: true });
  appendFileSync(localSecretsPath(install.home), `${envName(`${SLUG}/${RETELL_ID}/API_KEY`)}=${FAKE_RETELL_KEY}\n`);
  await json(install, ['settings', 'install', 'set', 'public_base_url', 'https://cardea.example.com']);

  const chosen = await json(install, ['phone-agent', 'options', SLUG]);
  expect(chosen.adapter).toBe(RETELL_ID);
  expect(chosen.reason).toBeNull();
  expect(chosen.voices.map((v: { id: string }) => v.id)).toEqual(['11labs-Fake', 'openai-Fake']);
  expect(chosen.numbers).toEqual([
    { number: FAKE_RETELL_NUMBER, taken: false },
    { number: OTHER_NUMBER, taken: false },
  ]);

  // Publishing keeps the voice and the number the page chose, and puts the agent on that number.
  const published = await json(
    install,
    ['phone-agent', 'publish', SLUG, '--voice', 'openai-Fake', '--number', OTHER_NUMBER],
    {
      ...person,
      confirm: true,
    },
  );
  expect(published).toMatchObject({ adapter: RETELL_ID, number: OTHER_NUMBER, attached: true });
  expect(retell.numbers.get(OTHER_NUMBER)).toBe(published.agent_id);
  expect(retell.numbers.get(FAKE_RETELL_NUMBER)).toBeUndefined();
  expect((retell.agents.get(published.agent_id) as { voice_id?: string }).voice_id).toBe('openai-Fake');
  const read = await receptionistSettings(install.home, toSlug(SLUG));
  if (!read.ok) throw new Error(read.reason);
  expect(read.settings.document.adapters.phone_agent?.settings).toMatchObject({
    voice_id: 'openai-Fake',
    number: OTHER_NUMBER,
  });

  // The page shows what is on the number now.
  const after = await json(install, ['phone-agent', 'options', SLUG]);
  expect(after).toMatchObject({ voice: 'openai-Fake', number: OTHER_NUMBER });

  // A number not written as +digits is refused before anything is sent.
  const bad = await install.run(['phone-agent', 'publish', SLUG, '--number', '555 0143', '--json'], {
    ...person,
    confirm: true,
  });
  expect(bad.exitCode).not.toBe(0);

  // Going back to Cardea takes the agent off the number and deletes it at Retell, and says so.
  const back = await json(install, ['settings', 'adapter', SLUG, 'phone_agent', 'none'], { ...person, confirm: true });
  expect(back.removed).toEqual({
    adapter: RETELL_ID,
    agent_id: published.agent_id,
    number: OTHER_NUMBER,
    detached: true,
    deleted: true,
  });
  expect(back.left ?? []).toEqual([]);
  expect(retell.numbers.get(OTHER_NUMBER)).toBeUndefined();
  expect(retell.agents.has(published.agent_id)).toBe(false);
  expect((await json(install, ['phone-agent', 'show', SLUG])).published).toBeNull();
  expect(install.printed()).not.toContain(FAKE_RETELL_KEY);
});
