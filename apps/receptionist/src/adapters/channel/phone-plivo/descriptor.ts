import type { AdapterDescriptor, Answers, Scope } from '@cardea/conversation';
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
        help: 'Create a key at https://console.deepgram.com/ for English speech. Caller audio goes to Deepgram for transcription. Replies are spoken by this receptionist’s text-to-speech voice when one is set (Google or OpenAI, with its character’s voice), otherwise by Deepgram. Cardea keeps only transcripts on this path. Leave routing blank for a dedicated line. On a shared line use comma-separated number=slug and digit=slug pairs. Known callers take priority, then the menu, then this receptionist. On other receptionists choose skip for the number and enter the line owner below.',
        fields: [
          {
            name: 'same_account_as_number',
            kind: 'boolean',
            required: true,
            label: 'Use the number account’s Plivo Auth Token to verify calls',
          },
          { name: 'DEEPGRAM_API_KEY', kind: 'secret', required: true, label: 'Deepgram API key' },
          { name: 'callers', kind: 'text', required: false, label: 'Known callers (e.g. +14155550123=sales)' },
          { name: 'menu', kind: 'text', required: false, label: 'Menu (e.g. 1=sales,2=support)' },
          {
            name: 'acceptFrom',
            kind: 'text',
            required: false,
            label: 'Accept shared calls from this line owner (slug)',
          },
        ],
        check(answers) {
          return routing(answers).success
            ? undefined
            : 'Use E.164 numbers or single digits mapped to receptionist slugs.';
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
