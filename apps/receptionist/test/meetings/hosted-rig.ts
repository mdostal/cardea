// The whole receptionist with a hosted meeting bot (J3-11 tests): `cardea init`, a voice, a public
// address and the service `cardea start` runs. The bot's service and the public address answer in
// process, in place of the global `fetch`; everything else on this machine is real.
import { type AdapterDescriptor, Secret } from '@cardea/conversation';
import { vi } from 'vitest';
import { z } from 'zod';
import { HOSTED_SECRETS, MEET_HOSTED_ID } from '../../src/adapters/channel/meet-hosted/settings.js';
import type { CliRuntime } from '../../src/operations/commander.js';
import { fakeVoice } from '../adapters/meet-hosted/rig.js';
import { type MeetingsHomeOptions, meetingsHome, person } from '../operations/meetings-home.js';
import { slug as toSlug } from '../store/fixtures.js';
import { fakeHostedBot, HOSTED_KEY, HOSTED_SIGNING, PUBLIC_URL } from '../support/fake-hosted-bot.js';
import { SLUG } from '../support/fake-providers.js';

export const VOICE = 'tts.test-voice';

/** A voice of one clip, a tenth of a second long, for everything. */
function voiceAdapter(): { adapter: AdapterDescriptor<string>; asked: ReturnType<typeof fakeVoice>['asked'] } {
  const { voice, asked } = fakeVoice(4);
  const adapter = {
    descriptorVersion: 1,
    id: VOICE,
    capability: 'tts',
    title: 'Test voice',
    summary: 'Says nothing, at length.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.strictObject({}),
    secrets: [],
    wizardSteps: [{ id: 'voice', title: 'Test voice', help: 'Nothing to choose.', fields: [] }],
    doctor: async () => [],
    create: async () => voice,
  } as AdapterDescriptor<string>;
  return { adapter, asked };
}

/** Where the test service's bots and the public address are; the rest of `fetch` is this machine's. */
function stubFetch(bot: ReturnType<typeof fakeHostedBot>): void {
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', ((input: string | URL | Request, init?: RequestInit) => {
    const { hostname } = new URL(input instanceof Request ? input.url : String(input));
    const ours = hostname.endsWith('.recall.ai') || hostname === new URL(PUBLIC_URL).hostname;
    return ours ? bot.fetch(input, init) : real(input, init);
  }) as typeof fetch);
}

/** The person at the terminal who knows the account of the service, and what they were asked. */
export function accountHolder(given: { key?: string; signing?: string; agrees?: string } = {}) {
  const questions: string[] = [];
  return {
    questions,
    isTerminal: true,
    confirm: true,
    async ask(question: string) {
      questions.push(question);
      return /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? given.agrees ?? 'yes';
    },
    async askSecret({ name }: { name: string }) {
      questions.push(`secret:${name}`);
      const key = name === HOSTED_SECRETS.apiKey;
      return Secret.of(key ? (given.key ?? HOSTED_KEY) : (given.signing ?? HOSTED_SIGNING));
    },
  } satisfies { questions: string[] } & Parameters<Awaited<ReturnType<typeof meetingsHome>>['run']>[1] &
    Partial<Pick<CliRuntime, 'askSecret'>>;
}

export async function hostedHome({ ready = true }: { ready?: boolean } = {}) {
  const bot = fakeHostedBot();
  stubFetch(bot);
  const voice = voiceAdapter();
  // A public listener on any free port.
  const options = { realJoiners: true, adapters: [voice.adapter], publicListener: undefined };
  const h = await meetingsHome(options as unknown as MeetingsHomeOptions);
  const giveVoice = async () => {
    const made = await h.services.setAdapter(
      h.home,
      { slug: toSlug(SLUG), capability: 'tts', adapter: VOICE },
      { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    );
    if (!made.ok) throw new Error(made.reason);
  };
  const publish = () => h.must(['settings', 'install', 'set', 'public_base_url', PUBLIC_URL], person);
  if (ready) {
    await giveVoice();
    await publish();
  }
  return Object.assign(h, {
    bot,
    said: voice.asked,
    giveVoice,
    publish,
    addHosted: (as = accountHolder()) => h.run(['meetings', 'joiners', 'add', SLUG, MEET_HOSTED_ID], as),
    /** Starts the service; its own handles, for the addresses and the end of it. */
    async open() {
      await h.start();
      const service = h.started.at(-1);
      if (service === undefined) throw new Error('the service did not start');
      return service;
    },
  });
}
export type HostedHome = Awaited<ReturnType<typeof hostedHome>>;
