import { realtimeTurnText, tapRealtime } from '../../../channels/realtime-taps.js';
import { type MeetingUtterance, type StreamingStt, UNNAMED_SPEAKER } from '../../../contracts/meeting.js';
import { plain } from '../../../meetings/behaviour/text.js';
import type { MeetingDuplex } from '../../../meetings/text-session.js';
import { wavPcm } from '../phone-audio.js';
import type { GeminiLiveRuntime } from './runtime.js';
import type { PcmMedia } from './session.js';

/** How long a sent or heard line is remembered when matching a caption that arrives afterwards. */
const SENT_WINDOW_MS = 10_000;

// Three 24 kHz samples cover two 16 kHz samples. Carry the unfinished
// interval across 512-sample packets, never across a receiver switch.
export function downsample() {
  let rest: number[] = [];
  return (samples: Int16Array) => {
    const input = [...rest, ...samples];
    const bytes = Buffer.alloc(Math.floor(input.length / 3) * 4);
    let i = 0;
    for (let j = 0; j < bytes.length; j += 4, i += 3) {
      const [a = 0, b = 0, c = 0] = input.slice(i, i + 3);
      bytes.writeInt16LE(Math.round((2 * a + b) / 3), j);
      bytes.writeInt16LE(Math.round((b + 2 * c) / 3), j + 2);
    }
    rest = input.slice(i);
    return bytes;
  };
}

export function meetingDuplex(runtime: GeminiLiveRuntime, now: () => number): MeetingDuplex {
  return async (input) => {
    const { pcm, media, conversation, contact, signal, mayInterrupt, report, heard, failed, held } = input;
    const { sessionId, realtime } = conversation;
    if (!realtime) throw new Error('Meeting needs a realtime governor');
    let open = true;
    const closing = new Set<() => void>();
    let send: Parameters<PcmMedia['onInput']>[0] = () => {};
    let interrupt = () => {};
    let address: Parameters<PcmMedia['onInput']>[2] = () => {};
    let active: { final(text: string): void; name?: string; last: number } | undefined;
    let convert = downsample();
    let unlinked = false;
    let forget: () => void = () => {};
    /** Tracks whether a speaker's sound actually went to the model, or was blocked while silent/grouped/held. */
    let lastSentAt = Number.NEGATIVE_INFINITY;
    let lastBlockedAt = Number.NEGATIVE_INFINITY;
    const sentBySpeaker = new Map<string, number>();
    const blockedBySpeaker = new Map<string, number>();
    const modelHeard: { at: number; text: string }[] = [];
    const audioSentFor = (line: MeetingUtterance): boolean => {
      const at = now();
      const key = plain(line.text);
      if (key !== '' && modelHeard.some((one) => at - one.at <= SENT_WINDOW_MS && one.text === key)) return true;
      if (held()) return false;
      const speaker = line.speaker?.trim() ?? '';
      const sent = Math.max(
        sentBySpeaker.get(speaker) ?? Number.NEGATIVE_INFINITY,
        speaker === '' ? lastSentAt : (sentBySpeaker.get('') ?? Number.NEGATIVE_INFINITY),
      );
      const blocked = Math.max(
        blockedBySpeaker.get(speaker) ?? Number.NEGATIVE_INFINITY,
        speaker === '' ? lastBlockedAt : (blockedBySpeaker.get('') ?? Number.NEGATIVE_INFINITY),
      );
      return sent > blocked && at - sent <= SENT_WINDOW_MS;
    };
    const close = () => {
      if (!open) return;
      open = false;
      forget();
      pcm.stop();
      // Told to only listen, the runner cuts what may not be heard any more; a notice being said is let finish.
      if (!unlinked) media.interrupt();
      for (const cb of closing) cb();
    };
    // Only listening, there is nothing for the model to hear or say (PANT-4301): the link is closed, so that losing it
    // cannot end the meeting, and the conversation goes on with the captions.
    const listensNow = (): boolean => {
      if (open && input.onlyListens?.() === true) {
        unlinked = true;
        close();
        input.unlinked?.();
      }
      return !open;
    };
    const onEvent: typeof input.onEvent = (event) => {
      // The model's side is over, not the conversation.
      if (!unlinked) input.onEvent(event);
    };
    const socket: PcmMedia = {
      onInput(audio, stop, text) {
        send = audio;
        interrupt = stop;
        address = text;
      },
      onClose(cb) {
        closing.add(cb);
      },
      isOpen: () => open,
      close() {
        close();
        failed();
      },
      clear: () => media.interrupt(),
      play(bytes) {
        if (!listensNow() && !held()) void pcm.play(bytes).catch(failed);
      },
      async synthesize(text, signal) {
        const wav = wavPcm(await pcm.synthesize(text, signal));
        if (!wav || wav.rate <= 0) throw new Error('Meeting voice requires PCM WAV');
        if (wav.rate === 24000) return wav.pcm;
        const out = Buffer.alloc(2 * Math.floor((wav.pcm.length * 12000) / wav.rate));
        for (let i = 0; i < out.length; i += 2)
          out.writeInt16LE(wav.pcm.readInt16LE(2 * Math.floor((i * wav.rate) / 48000)), i);
        return out;
      },
    };
    const stream: StreamingStt = (final) => {
      const track = { final, last: -Infinity, name: undefined as string | undefined };
      return {
        push(samples, frame) {
          if (!frame) return;
          if (listensNow() || held() || !mayInterrupt()) {
            if (active === track) active = undefined;
            if (frame.voiced) {
              const at = now();
              lastBlockedAt = at;
              blockedBySpeaker.set(frame.name?.trim() ?? '', at);
            }
            return;
          }
          if (frame.voiced) {
            const at = now();
            track.name = frame.name;
            track.last = at;
            if (active !== track && (!active || at - active.last >= 150)) {
              active = track;
              conversation.noteSpeaker?.(track.name ?? UNNAMED_SPEAKER);
              convert = downsample();
            }
            if (active === track) {
              lastSentAt = at;
              sentBySpeaker.set(track.name?.trim() ?? '', at);
            }
          }
          if (active === track) send(convert(samples));
        },
        close() {
          if (active === track) active = undefined;
        },
      };
    };
    const governor = tapRealtime(realtime, {
      heard(turn) {
        heard();
        const text = realtimeTurnText(turn);
        const at = now();
        lastSentAt = at;
        const key = plain(text);
        if (key !== '') {
          modelHeard.push({ at, text: key });
          if (modelHeard.length > 10) modelHeard.shift();
        }
        active?.final(text);
      },
    });
    signal.addEventListener('abort', close, { once: true });
    if (signal.aborted) return;
    forget = input.onListens?.(() => void listensNow()) ?? forget;
    try {
      runtime.bindMedia(sessionId, { socket, streamId: sessionId });
      await runtime.attach({ sessionId, contact, conversation: { ...conversation, realtime: governor }, onEvent });
      if (!open) return;
      pcm.listen(
        stream,
        (line) => {
          // Where the words come first, the caption decides who answers. A line that is not the model's to answer is
          // written down all the same (including during takeover), and goes to it with the next one that is (PANT-4527).
          if (!open) return;
          const becomes = input.words(line, audioSentFor(line));
          if (becomes === 'stop') interrupt();
          if (becomes !== 'answer' || !open || held()) return;
          const before = input.missed();
          conversation.noteSpeaker?.(line.speaker ?? UNNAMED_SPEAKER);
          address(line.text, before);
        },
        () => {
          if (open && !held() && mayInterrupt()) interrupt();
        },
        report,
      );
    } catch (error) {
      close();
      throw error;
    }
  };
}
