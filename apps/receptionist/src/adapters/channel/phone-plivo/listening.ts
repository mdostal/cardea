// A Plivo call heard by the receptionist's own speech-to-text adapter (PANT-2932, D16-D19): the caller's
// 8 kHz mu-law goes to the `stt` capability as it arrives (as 16-bit PCM when the adapter takes no mu-law),
// and its phrases reach the conversation as the channel's own listener gave them. A listener that fails
// ends the call with the speech failure line; caller audio never goes to a provider the operator did not
// choose. Failures are logged by kind only.
import { type SttAdapter, SttError } from '@cardea/conversation';
import { LINE_RATE, mulawToLinear } from '../../../speech/telephone-audio.js';
import type { Speech } from './media.js';
import type { VoiceLog } from './voice.js';

/** The longest phrase the conversation takes from a listener, as from the channel's own. */
export const PHRASE_MAX_CHARS = 3000;

/** 8 kHz mu-law as 16-bit little-endian PCM. */
function linearOf(bytes: Uint8Array): Buffer {
  const out = Buffer.alloc(bytes.length * 2);
  for (let i = 0; i < bytes.length; i++) out.writeInt16LE(mulawToLinear(bytes[i] ?? 0xff), i * 2);
  return out;
}

const kindOf = (error: unknown) => (error instanceof SttError ? error.kind : 'invalid_output');

/** True when `stt` can hear a phone line: it takes mu-law, or PCM the channel converts it to. */
export const hearsPhone = (stt: SttAdapter): boolean =>
  stt.encodings.includes('mulaw') || stt.encodings.includes('pcm16');

/** The listener of a call whose stt adapter is set but cannot be made or cannot hear a phone line. */
export const unheard: SttAdapter = Object.freeze({
  id: 'stt.unheard',
  encodings: Object.freeze(['mulaw' as const]),
  maxBufferedBytes: 1,
  listen(): never {
    throw new SttError('unavailable', 'stt: unavailable');
  },
});

/** Speech for one call: listens with `stt`, and speaks as `voice` does. */
export function adapterListening(stt: SttAdapter, voice: Omit<Speech, 'listen'>, log?: VoiceLog): Speech {
  const encoding = stt.encodings.includes('mulaw') ? 'mulaw' : 'pcm16';
  return {
    ...voice,
    listen(receive, fail) {
      const controller = new AbortController();
      let open = true;
      const failOnce = (kind: string) => {
        if (!open) return;
        open = false;
        controller.abort();
        log?.warn({ adapterId: stt.id, kind }, 'Plivo call speech-to-text adapter failed');
        fail();
      };
      let stream: ReturnType<SttAdapter['listen']> | undefined;
      try {
        stream = stt.listen({
          encoding,
          sampleRate: LINE_RATE,
          signal: controller.signal,
          onPhrase(phrase) {
            if (!open) return;
            if (phrase.text.length > PHRASE_MAX_CHARS) return failOnce('invalid_output');
            if (phrase.final ? phrase.text.trim() : phrase.text)
              receive(phrase.text, phrase.final, phrase.quiet === true);
          },
          onError: (error) => failOnce(kindOf(error)),
        });
      } catch (error) {
        // Refused before it heard anything: the bridge is still being built, so say so on the next turn.
        queueMicrotask(() => failOnce(kindOf(error)));
      }
      return {
        audio(bytes) {
          if (!open || !stream) return;
          try {
            stream.audio(encoding === 'mulaw' ? bytes : linearOf(bytes));
          } catch (error) {
            failOnce(kindOf(error));
          }
        },
        close() {
          if (!open) return;
          open = false;
          controller.abort();
          stream?.close();
        },
      };
    },
  };
}
