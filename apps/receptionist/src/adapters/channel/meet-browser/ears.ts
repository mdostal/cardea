import { z } from 'zod';
import type { MeetingAudioMetric, MeetingUtterance, StreamingStt } from '../../../contracts/meeting.js';
import type { JoinerClock } from './joiner.js';

const trackId = z.number().int().positive();
const packet = z.union([
  z.object({ id: trackId, ended: z.literal(true) }),
  z.object({
    id: trackId,
    name: z.string().max(120).optional(),
    at: z.number().nonnegative(),
    audio: z.string().length(1368),
  }),
]);

interface Receiver {
  stream: ReturnType<StreamingStt>;
  name?: string;
  lastVoice?: number;
  onset?: number;
  talking: boolean;
}

export function meetingEars(
  clock: JoinerClock,
  deliver: (line: MeetingUtterance) => void,
  barge: (at: number) => void,
  report: (metric: MeetingAudioMetric) => void,
  disable: () => void,
) {
  const receivers = new Map<number, Receiver>();
  let open: StreamingStt | undefined;
  let closed = false;
  let lastFrame = 0;
  let lastVoice = -Infinity;
  let lastFinal = -Infinity;
  const waiting: { line: MeetingUtterance; since: number }[] = [];

  function clear() {
    open = undefined;
    for (const receiver of receivers.values()) receiver.stream.close();
    receivers.clear();
  }
  function fallback(fallback: NonNullable<MeetingAudioMetric['fallback']>) {
    if (closed || !open) return;
    clear();
    disable();
    report({ fallback });
    for (const item of waiting.splice(0)) deliver(item.line);
  }
  function frame(raw: unknown) {
    if (!open || closed) return;
    const parsed = packet.safeParse(raw);
    if (!parsed.success) return fallback('capture_failed');
    const data = parsed.data;
    let receiver = receivers.get(data.id);
    if ('ended' in data) {
      receivers.delete(data.id);
      receiver?.stream.close();
      return;
    }
    const bytes = Buffer.from(data.audio, 'base64');
    if (bytes.length !== 1024) return fallback('capture_failed');
    const samples = new Int16Array(bytes.buffer, bytes.byteOffset, 512);
    lastFrame = clock.now();
    try {
      if (!receiver) {
        if (receivers.size >= 16) return fallback('capture_failed');
        const stream = open(
          (text) => {
            const current = receivers.get(data.id);
            if (!current || current.stream !== stream || closed || !text.trim()) return;
            lastFinal = clock.now();
            const index = waiting.findIndex(({ line }) => line.speaker === current.name || !current.name);
            if (index >= 0) waiting.splice(index, 1);
            deliver({
              text: text.trim().slice(0, 4000),
              speaker: current.name || 'Participant',
              speechEnd: current.lastVoice,
            });
          },
          () => fallback('stt_failed'),
        );
        if (!open) return stream.close();
        receiver = { stream, talking: false };
        receivers.set(data.id, receiver);
      }
      // Two consecutive ~21 ms frames above -36 dBFS reject isolated clicks.
      const power = samples.reduce((sum, x) => sum + x * x, 0) / samples.length;
      if (power >= 520 ** 2) {
        lastVoice = lastFrame;
        receiver.name = data.name || receiver.name;
        receiver.lastVoice = data.at;
        if (!receiver.talking && receiver.onset !== undefined) {
          receiver.talking = true;
          barge(receiver.onset);
        }
        receiver.onset ??= data.at - 512 / 24;
      } else {
        if (data.at - (receiver.lastVoice ?? 0) >= 160) receiver.talking = false;
        if (!receiver.talking) receiver.onset = undefined;
      }
      receiver.stream.push(samples);
    } catch {
      fallback('stt_failed');
    }
  }
  return {
    start(stt: StreamingStt) {
      if (closed) return;
      open = stt;
      lastFrame = clock.now();
    },
    frame,
    failed: () => fallback('capture_failed'),
    captions(lines: MeetingUtterance[]) {
      if (closed) return;
      if (!open) {
        for (const line of lines) deliver(line);
        return;
      }
      const now = clock.now();
      for (const line of lines) {
        // Captions usually settle just after their matching STT final.
        if (now - lastFinal > 1600 || lastVoice > lastFinal) waiting.push({ line, since: now });
      }
      if (now - lastFrame >= 2500 || (waiting.length && now - lastVoice > 2500)) fallback('no_audio');
      else if (waiting[0] && now - waiting[0].since >= 3500) fallback('stt_failed');
    },
    close() {
      closed = true;
      clear();
      waiting.length = 0;
    },
  };
}
