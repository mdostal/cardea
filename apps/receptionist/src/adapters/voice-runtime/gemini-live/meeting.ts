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
  return async ({ pcm, media, conversation, contact, signal, mayInterrupt, report, onEvent, heard, failed, held }) => {
    const { sessionId, realtime } = conversation;
    if (!realtime) throw new Error('Meeting needs a realtime governor');
    let open = true;
    const closing = new Set<() => void>();
    let send: Parameters<PcmMedia['onInput']>[0] = () => {};
    let interrupt = () => {};
    let address = (_text: string) => {};
    let active: { final(text: string): void; name?: string; last: number } | undefined;
    let convert = downsample();
    const close = () => {
      if (!open) return;
      open = false;
      pcm.stop();
      media.interrupt();
      for (const cb of closing) cb();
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
        if (open && !held()) void pcm.play(bytes).catch(failed);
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
          if (!open || held() || !mayInterrupt() || !frame) return;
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
    try {
      runtime.bindMedia(sessionId, { socket, streamId: sessionId });
      await runtime.attach({ sessionId, contact, conversation: { ...conversation, realtime: governor }, onEvent });
      if (!open) return;
      pcm.listen(
        stream,
        (line) => {
          // In addressed mode the local Meet caption is the admission check.
          // Never replay a buffer that might include an unrelated conversation.
          if (!open || held() || mayInterrupt() || !mayInterrupt(line.text, line.speaker)) return;
          conversation.noteSpeaker?.(line.speaker ?? UNNAMED_SPEAKER);
          address(line.text);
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
