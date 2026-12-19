// Two fake speech-to-text adapters of different shapes (PANT-2932), `stt.ears` and `stt.parrot`, and a
// `stt.deepgram` that hears a script instead of reaching Deepgram. Each keeps
// the `SttAdapter` contract, hears the next line of a shared script in any audio it is sent (an interim guess
// first, then the final phrase) and remembers who heard what, so a test can tell which adapter listened.
import {
  type AdapterDescriptor,
  type ListenRequest,
  type SttAdapter,
  type SttEncoding,
  SttError,
  type SttErrorKind,
} from '@cardea/conversation';
import { z } from 'zod';
import { DEEPGRAM_KEY_SECRET, deepgramListener, STT_DEEPGRAM_ID } from '../../src/adapters/stt/deepgram.js';

export interface HeardLine {
  adapterId: string;
  text: string;
  encoding: SttEncoding;
  sampleRate: number;
}

export interface FakeEarsOptions {
  encodings: readonly SttEncoding[];
  maxBufferedBytes: number;
  /** The next line a caller says; a fixed phrase when it gives none. */
  next?: () => string | undefined;
}

/** A fake listener that keeps the `SttAdapter` contract and remembers every line it heard. */
export function fakeEars(id: string, heard: HeardLine[], opts: FakeEarsOptions): SttAdapter {
  const refuse = (kind: SttErrorKind) => new SttError(kind, `${id}: ${kind}`);
  return {
    id,
    encodings: opts.encodings,
    maxBufferedBytes: opts.maxBufferedBytes,
    listen(req: ListenRequest) {
      if (!opts.encodings.includes(req.encoding)) throw refuse('unsupported_audio');
      if (req.signal.aborted) throw refuse('cancelled');
      let open = true;
      const end = () => {
        open = false;
      };
      req.signal.addEventListener('abort', end, { once: true });
      return {
        audio(bytes) {
          if (!open) return;
          if (bytes.length > opts.maxBufferedBytes) {
            end();
            req.onError(refuse('overflow'));
            return;
          }
          const text = opts.next ? opts.next() : 'I would like to book a meeting.';
          if (text === undefined || text === '') return;
          // Heard on the next turn, as a provider's answer would be.
          queueMicrotask(() => {
            if (!open) return;
            req.onPhrase({ text: text.split(' ')[0] ?? text, final: false });
            if (!open) return;
            heard.push({ adapterId: id, text, encoding: req.encoding, sampleRate: req.sampleRate });
            req.onPhrase({ text, final: true });
          });
        },
        close: end,
      };
    },
  };
}

export const STT_EARS_ID = 'stt.ears';
export const STT_PARROT_ID = 'stt.parrot';

function fakeDescriptor(id: `stt.${string}`, title: string, make: () => SttAdapter): AdapterDescriptor<'stt'> {
  return {
    descriptorVersion: 1,
    id,
    capability: 'stt',
    title,
    summary: `${title}: a fake listener for tests.`,
    firstParty: false,
    settingsVersion: 1,
    settingsSchema: z.strictObject({}),
    secrets: [],
    wizardSteps: [{ id: 'listen', title, help: 'Nothing to set: a fake listener for tests.', fields: [] }],
    async doctor() {
      return [{ level: 'ok', message: `${id}: ready` }];
    },
    async create() {
      return make();
    },
  };
}

/**
 * `stt.ears` (mu-law only, a small buffer) and `stt.parrot` (mu-law and PCM, a large one): two listeners a
 * receptionist can be switched between by settings. Both hear the lines `next` gives.
 */
export function fakeSttAdapters(next: () => string | undefined): {
  adapters: AdapterDescriptor<'stt'>[];
  heard: HeardLine[];
} {
  const heard: HeardLine[] = [];
  return {
    adapters: [
      fakeDescriptor(STT_EARS_ID, 'Fake ears', () =>
        fakeEars(STT_EARS_ID, heard, { encodings: ['mulaw'], maxBufferedBytes: 16_000, next }),
      ),
      fakeDescriptor(STT_PARROT_ID, 'Fake parrot', () =>
        fakeEars(STT_PARROT_ID, heard, { encodings: ['mulaw', 'pcm16'], maxBufferedBytes: 128_000, next }),
      ),
    ],
    heard,
  };
}

/**
 * `stt.deepgram` as shipped (its key, its wizard step, its doctor) hearing the lines `next` gives instead of
 * Deepgram, so a Plivo call test keeps off the network. `keys` holds the key each listener was made with.
 */
export function fakeDeepgramStt(
  next: () => string | undefined,
  heard: HeardLine[] = [],
): { adapter: AdapterDescriptor<'stt'>; heard: HeardLine[]; keys: (string | undefined)[] } {
  const keys: (string | undefined)[] = [];
  return {
    adapter: {
      ...deepgramListener,
      async create(scope) {
        keys.push((await scope.secrets.get(DEEPGRAM_KEY_SECRET))?.reveal());
        return fakeEars(STT_DEEPGRAM_ID, heard, { encodings: ['mulaw', 'pcm16'], maxBufferedBytes: 64_000, next });
      },
    },
    heard,
    keys,
  };
}
