import type { AdapterDescriptor, Answers, Scope } from '@cardea/conversation';
import { deepgramPriceLine } from '../../prices.js';
import { PLIVO, type PlivoWiring, plivoChannel, settingsSchema } from './adapter.js';
import { deepgram, type Speech } from './media.js';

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
/**
 * The channel's own speech on a line with no Deepgram key (PANT-2932): calls are heard by the stt adapter
 * and spoken by the tts adapter, and anything left to it fails, which the caller hears as the failure line.
 */
const keyless: Speech = {
  deaf: true,
  listen(_receive, fail) {
    queueMicrotask(fail);
    return { audio() {}, close() {} };
  },
  async speak() {
    throw new Error('No Deepgram key');
  },
};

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
      ...[
        'voice',
        'menu',
        'action',
        'result',
        'confirm',
        'dial',
        'outbound',
        'screen',
        'operator',
        'ring',
        'meeting',
      ].map((pathSuffix) => ({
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
        // Asked by the stt.deepgram step and copied here (PANT-2932); an install from before keeps its own.
        name: 'DEEPGRAM_API_KEY',
        purpose:
          'Transcribe live calls when no speech-to-text adapter is set, and speak them when no text-to-speech adapter is set.',
        required: false,
        receptionistOnly: true,
      },
    ],
    wizardSteps: [
      {
        id: 'calls',
        title: 'Plivo calls',
        // In plain words (PANT-2746, f37, f45).
        help: [
          'Plivo carries the call; this receptionist’s speech-to-text adapter turns what callers say into text. That is Deepgram, a speech service, unless you choose another; its key is asked in its own step. Replies use this receptionist’s voice when one is set, otherwise Deepgram’s. Cardea keeps only the written words of the call.',
          // What Deepgram costs when it listens and speaks, as it does unless other adapters are set (PANT-3164).
          deepgramPriceLine(),
        ].join('\n'),
        fields: [
          {
            name: 'same_account_as_number',
            kind: 'boolean',
            required: true,
            label: 'Verify incoming calls with the Plivo account token',
          },
          { name: 'shared', kind: 'boolean', required: true, label: 'This number is shared with another receptionist' },
        ],
      },
      {
        id: 'routing',
        title: 'Shared Plivo number',
        when: (own) => own.shared === true,
        fields: [
          {
            name: 'callers',
            kind: 'text',
            required: false,
            label: 'Callers sent to another receptionist by short name (e.g. +14155550123=sales)',
          },
          {
            name: 'menu',
            kind: 'text',
            required: false,
            label: 'Keypad menu to other receptionists by short name (e.g. 1=sales,2=support)',
          },
          {
            name: 'acceptFrom',
            kind: 'text',
            required: false,
            label: 'Short name of the receptionist that owns the number',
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
      if (!(await ctx.hasSecret('AUTH_TOKEN')))
        return [{ level: 'fail', message: 'Missing AUTH_TOKEN', fix: 'Run Plivo setup.' }];
      if (!(await ctx.hasSecret('DEEPGRAM_API_KEY')))
        return [
          {
            level: 'note',
            message:
              'Plivo call credentials are set (offline check). Calls are heard by the speech-to-text adapter and spoken by the text-to-speech adapter; this line has no Deepgram key of its own for either.',
          },
        ];
      return [
        {
          level: 'ok',
          message:
            'Plivo call credentials are set (offline check). The speech-to-text adapter hears calls when one is set, otherwise Deepgram; replies use the text-to-speech adapter when one is set, otherwise Deepgram.',
        },
      ];
    },
    async create(scope, settings) {
      const parsed = settingsSchema.parse(settings ?? {});
      if (!wire) throw new Error('Plivo calls require the running service.');
      const key = (await scope.secrets.get('DEEPGRAM_API_KEY'))?.reveal();
      return plivoChannel(scope.id, parsed, await wire(scope), key ? deepgram(key) : keyless, async () =>
        (await scope.secrets.get('AUTH_TOKEN'))?.reveal(),
      );
    },
  };
}
