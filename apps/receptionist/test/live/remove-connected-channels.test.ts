// PANT-2587: removing a receptionist while the service runs stops its text channels in that service.
// Nothing of it stays connected to the platform, its settings are not read again, and the channels of
// the other receptionists go on. The install is the one of the channels acceptance.
import { afterEach, describe, expect, it } from 'vitest';
import {
  type ChannelsInstall,
  channelsInstall,
  OTHER_SLUG,
  SLUG,
  TELEGRAM,
  telegramAccount,
  thinking,
  until,
} from '../acceptance/channels-rig.js';
import { slug as toSlug } from '../store/fixtures.js';

/** The rig reads the stored channels again this often, so this many milliseconds hold several reads. */
const SEVERAL_POLLS_MS = 600;

let install: ChannelsInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

describe('removing a receptionist that has a text channel connected', () => {
  it('stops its channels in the running service, keeps the record of its chat and leaves the others alone', async () => {
    install = await channelsInstall();
    const { h } = install;
    h.script(thinking((said) => ({ say: `You said: ${said}`, action: null })));
    // The second one was added with no model; the scripted one needs no key.
    const llm = { capability: 'llm', adapter: 'llm.openai', settings: { model: 'gpt-5.4-mini' } };
    const by = { actor: 'operator', via: 'cli', confirmedVia: 'prompt' } as const;
    expect(await h.services.setAdapter(h.home, { slug: toSlug(OTHER_SLUG), ...llm }, by)).toMatchObject({ ok: true });
    const riley = telegramAccount();
    for (const name of [SLUG, OTHER_SLUG]) {
      await install.connect(TELEGRAM, name);
      await install.serveGuests(TELEGRAM, name);
      expect(await install.write(riley, 'Hello, this is Riley Sample.', name)).toBe(
        'You said: Hello, this is Riley Sample.',
      );
    }

    const run = await h.run(['receptionist', 'remove', OTHER_SLUG, '--now', '--json'], { confirm: true });
    expect(run.err).toBe('');
    expect(JSON.parse(run.out)).toMatchObject({ slug: OTHER_SLUG, counts: { calls: 1 }, callsNotKept: [] });

    expect(h.started[0]?.channels().map((one) => one.slug)).toEqual([SLUG]);
    const answered = install.received(riley, OTHER_SLUG).length;
    await install.post(riley, 'Are you still there?', OTHER_SLUG);
    await new Promise((resolve) => setTimeout(resolve, SEVERAL_POLLS_MS));
    expect(install.received(riley, OTHER_SLUG)).toHaveLength(answered);
    const aboutIt = h
      .printed()
      .split('\n')
      .filter((line) => /"level":(40|50|60)/.test(line) && line.includes(OTHER_SLUG));
    expect(aboutIt).toEqual([]);

    await until(async () => (await install?.listed())?.[0]?.state === 'running');
    expect(await install.write(riley, 'And you?')).toBe('You said: And you?');
  });
});
