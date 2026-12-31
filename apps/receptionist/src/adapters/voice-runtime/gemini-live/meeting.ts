import { realtimeTurnText, tapRealtime } from '../../../channels/realtime-taps.js';
import { type StreamingStt, UNNAMED_SPEAKER } from '../../../contracts/meeting.js';
import type { MeetingDuplex } from '../../../meetings/text-session.js';
import { wavPcm } from '../phone-audio.js';
import type { GeminiLiveRuntime } from './runtime.js';
import type { PcmMedia } from './session.js';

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
          if (listensNow() || held() || !mayInterrupt() || !frame) return;
          if (frame.voiced) {
            track.name = frame.name;
            track.last = now();
            if (active !== track && (!active || now() - active.last >= 150)) {
              active = track;
              conversation.noteSpeaker?.(track.name ?? UNNAMED_SPEAKER);
              convert = downsample();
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
        active?.final(realtimeTurnText(turn));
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
          // written down all the same, and goes to it with the next one that is (PANT-4527).
          if (!open || held()) return;
          const becomes = input.words(line);
          if (becomes === 'stop') interrupt();
          if (becomes !== 'answer' || !open) return;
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
