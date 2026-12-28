// What a receptionist's hosted meeting bot needs (j3-hosted-bot-join), from what is stored already: its
// own voice, the public address, its route on the public listener and how long it may stay. Nothing is
// asked of the operator for it. The composition root builds this when a joiner is created.
import type { TtsAdapter } from '@cardea/conversation';
import type { HostedBots } from '../adapters/channel/meet-hosted/bots.js';
import type { MeetHostedWiring } from '../adapters/channel/meet-hosted/descriptor.js';
import { MEET_HOSTED_ID } from '../adapters/channel/meet-hosted/settings.js';
import type { HomeRuntime } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import { PUBLIC_BASE_URL_KEY, readInstallSetting } from '../phone/stored.js';
import { createRouteBindings } from '../public/binding.js';
import { meetingsOf, pronunciationsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { wrapTtsWithPronunciations } from '../speech/pronunciation.js';
import { openReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openSystemStore } from '../store/system-store.js';

export async function storedHostedWiring(deps: {
  home: HomePath;
  slug: Slug;
  runtime: HomeRuntime;
  bots: HostedBots;
}): Promise<MeetHostedWiring> {
  const { home, slug, runtime, bots } = deps;
  const voice = await runtime.resolver.get(slug, 'tts');
  const { store, close } = await openReceptionistFile(home, slug);
  try {
    const settings = (await readSettings(store)).document;
    const pronunciations = pronunciationsOf(settings);
    return {
      voice: voice.ok ? wrapTtsWithPronunciations(voice.instance as TtsAdapter, pronunciations) : undefined,
      maxMinutes: meetingsOf(settings).max_minutes,
      bots,
      publicBaseUrl: () => readInstallSetting(home, PUBLIC_BASE_URL_KEY),
      async routeId() {
        const receptionist = await runtime.access.receptionist(slug);
        if (receptionist === undefined) return undefined;
        const system = await openSystemStore(home);
        try {
          const bound = await createRouteBindings(system).bindRoute(
            { receptionistId: receptionist.id },
            MEET_HOSTED_ID,
          );
          return bound.routeId;
        } finally {
          await system.close();
        }
      },
    };
  } finally {
    await close();
  }
}
