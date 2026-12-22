import type { AdapterDescriptor, Answers, Scope } from '@cardea/conversation';
import { deepgramPriceLine } from '../../prices.js';
import { PLIVO, type PlivoWiring, plivoChannel, settingsSchema } from './adapter.js';
import { deepgram } from './media.js';

export function routing(own: Answers) {
  function map(value: unknown) {
    const entries = new Map<string, string>();
    for (const item of String(value ?? '').split(',')) {
      if (!item.trim()) continue;
      const [key, target, ...extra] = item.split('=').map((part) => part.trim());
      if (!key || !target || extra.length || entries.has(key)) return null;
      entries.set(key, target);
    }
    return Object.fromEntries(entries);
  }
  return settingsSchema.safeParse({
    callers: map(own.callers),
    menu: map(own.menu),
    acceptFrom: own.acceptFrom || undefined,
  });
}
export function plivoDescriptor(wire?: (scope: Scope) => Promise<PlivoWiring>): AdapterDescriptor<'channel'> {
  return {
    descriptorVersion: 1,
    id: PLIVO,
    capability: 'channel',
    title: 'Phone (Plivo)',
    summary: 'Answer, screen and forward a Plivo line, optionally shared.',
    firstParty: false,
    settingsVersion: 1,
    settingsSchema,
    routes: [
      ...['voice', 'menu', 'action', 'result', 'confirm', 'outbound', 'screen'].map((pathSuffix) => ({
        kind: 'http' as const,
        method: 'POST' as const,
        pathSuffix,
        rawBody: true as const,
      })),
      { kind: 'ws', method: 'GET', pathSuffix: 'media' },
    ],
    secrets: [
      { name: 'AUTH_TOKEN', purpose: 'Verify Plivo call signatures.', required: true, receptionistOnly: true },
      {
        name: 'DEEPGRAM_API_KEY',
        purpose: 'Transcribe live calls, and speak them when no text-to-speech adapter is set.',
        required: true,
        receptionistOnly: true,
      },
    ],
    wizardSteps: [
      {
        id: 'calls',
        title: 'Plivo calls',
        // In plain words, and the shared-line fields marked as such (PANT-2746, f37, f45, f13).
        help: [
          'Plivo carries the call; Deepgram, a speech service, turns what callers say into text. Create a Deepgram key at https://console.deepgram.com/ (English speech). Replies use this receptionist’s voice when one is set, otherwise Deepgram’s. Cardea keeps only the written words of the call.',
          // What the key costs, before it is asked for (PANT-3164).
          deepgramPriceLine(),
          'The last three questions are only for a number shared by several receptionists. For a number of its own, leave them empty.',
        ].join('\n'),
        fields: [
          {
            name: 'same_account_as_number',
            kind: 'boolean',
            required: true,
            label: 'Check that calls really come from your Plivo account, with the key you gave for the number',
          },
          { name: 'DEEPGRAM_API_KEY', kind: 'secret', required: true, label: 'Deepgram API key' },
          {
            name: 'callers',
            kind: 'text',
            required: false,
            label: 'Shared number only: callers sent to another receptionist by short name (e.g. +14155550123=sales)',
          },
          {
            name: 'menu',
            kind: 'text',
            required: false,
            label: 'Shared number only: keypad menu to other receptionists by short name (e.g. 1=sales,2=support)',
          },
          {
            name: 'acceptFrom',
            kind: 'text',
            required: false,
            label: 'Shared number only: short name of the receptionist that owns the number',
          },
        ],
        check(answers) {
          return routing(answers).success
            ? undefined
            : 'Use numbers starting with + or single digits, each followed by = and a receptionist’s short name.';
        },
      },
    ],
    async doctor(ctx) {
      for (const name of ['AUTH_TOKEN', 'DEEPGRAM_API_KEY'])
        if (!(await ctx.hasSecret(name)))
          return [{ level: 'fail', message: `Missing ${name}`, fix: 'Run Plivo setup.' }];
      return [
        {
          level: 'ok',
          message:
            'Plivo call credentials are set (offline check). Deepgram transcribes; replies use the text-to-speech adapter when one is set, otherwise Deepgram.',
        },
      ];
    },
    async create(scope, settings) {
      const parsed = settingsSchema.parse(settings ?? {});
      const key = (await scope.secrets.get('DEEPGRAM_API_KEY'))?.reveal();
      if (!wire || !key) throw new Error('Plivo calls require the running service and a Deepgram key.');
      return plivoChannel(scope.id, parsed, await wire(scope), deepgram(key), async () =>
        (await scope.secrets.get('AUTH_TOKEN'))?.reveal(),
      );
    },
  };
}
