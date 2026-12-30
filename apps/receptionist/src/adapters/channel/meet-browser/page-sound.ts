// The sound of the whole meeting for its recording (PANT-4250, s42-sound), mixed in the Meet page: what the other
// people say and what Cardea says itself. It is apart from the sound a speech service gets (remote-audio.ts) and from
// the voice runtime's, so it is the same however the meeting is heard, captions too. Installed only for a meeting
// whose sound may be kept, and silent until it is started, after everybody was told.
import { z } from 'zod';

interface Track {
  kind: string;
  readyState?: string;
}
type Stream = object;
interface Node {
  readonly numberOfOutputs?: number;
  connect(target: unknown, output?: number): void;
}
interface Context {
  resume(): Promise<void>;
  close(): Promise<void>;
  destination: Node;
  createMediaStreamSource(stream: Stream): Node;
  createGain(): Node & { gain: { value: number } };
  createScriptProcessor(
    size: number,
    inputs: number,
    outputs: number,
  ): Node & {
    onaudioprocess?: ((event: { inputBuffer: { getChannelData(channel: number): Float32Array } }) => void) | null;
  };
}
interface Sink {
  muted: boolean;
  srcObject: Stream | null;
  play(): Promise<void>;
  pause(): void;
}
declare const Audio: new () => Sink;
declare const MediaStream: new (tracks: Track[]) => Stream;
declare const AudioContext: new (opts: { sampleRate: number }) => Context;
declare const location: { origin: string };
declare const window: {
  top: unknown;
  RTCPeerConnection?: new (
    ...args: unknown[]
  ) => { addEventListener(event: 'track', fn: (event: { track: Track }) => void): void };
  AudioWorkletNode?: new (
    context: { createMediaStreamDestination(): { stream: Stream } },
    name: string,
    options?: unknown,
  ) => Node;
  cardeaVoice?: { own?(): Stream };
  cardeaSoundFrame?(packet: unknown): Promise<void>;
  cardeaSound?: { start(): Promise<void>; stop(): void; peersDone(): void };
};

/** Samples in one packet, 171 ms of them: a power of two, as the page's mixer wants it. */
const PACKET = 4096;

/** Serialized into the page before Meet's first script; its constants live inside. */
export function installPageSound() {
  if (location.origin !== 'https://meet.google.com' || window !== window.top) return;
  const size = 4096;
  // About ten seconds on their way to Cardea. A page that is further behind drops some; the gap is silent.
  const mostWaiting = 60;
  const heard: { stream: Stream; track?: Track }[] = [];
  let decodes = false;
  let peers = true;
  let running: { context: Context; add(one: (typeof heard)[number]): void; close(): void } | undefined;

  const hear = (stream: Stream, track?: Track) => {
    const one = { stream, ...(track ? { track } : {}) };
    heard.push(one);
    try {
      running?.add(one);
    } catch {}
  };
  // Meet decodes the people's sound in a worklet of its own: that is where it is. The tracks of its connections are
  // then silent or the same again, and count only while it does not. It has one output for each voice heard at once
  // (three today): taking the first alone keeps one person and loses everybody else.
  if (window.AudioWorkletNode)
    window.AudioWorkletNode = new Proxy(window.AudioWorkletNode, {
      construct(target, args, newTarget) {
        const node = Reflect.construct(target, args, newTarget);
        if (args[1] === 'neteq-processor')
          try {
            for (let i = 0; i < (node.numberOfOutputs ?? 1); i++) {
              const out = args[0].createMediaStreamDestination();
              node.connect(out, i);
              decodes = true;
              hear(out.stream);
            }
          } catch {}
        return node;
      },
    });
  if (window.RTCPeerConnection)
    window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
      construct(target, args, newTarget) {
        const peer = Reflect.construct(target, args, newTarget);
        if (peers)
          peer.addEventListener('track', ({ track }: { track: Track }) => {
            if (track.kind === 'audio') hear(new MediaStream([track]), track);
          });
        return peer;
      },
    });

  window.cardeaSound = {
    /** The connections made from here on are Cardea's own: what they bring is its own voice again. */
    peersDone() {
      peers = false;
    },
    async start() {
      if (running) return;
      const send = window.cardeaSoundFrame;
      if (!send) throw new Error('No way to hand over the sound');
      const context = new AudioContext({ sampleRate: 24000 });
      const all = context.createGain();
      const tracks = context.createGain();
      tracks.connect(all);
      const mixer = context.createScriptProcessor(size, 1, 1);
      all.connect(mixer);
      // Its output stays silent; connected, it runs all the time, also while nobody speaks.
      mixer.connect(context.destination);
      const sinks: Sink[] = [];
      let waiting = 0;
      mixer.onaudioprocess = ({ inputBuffer }) => {
        tracks.gain.value = decodes ? 0 : 1;
        if (waiting >= mostWaiting) return;
        const pcm = Int16Array.from(inputBuffer.getChannelData(0), (x) =>
          Math.round(Math.max(-1, Math.min(1, x)) * 32767),
        );
        const bytes = new Uint8Array(pcm.buffer);
        let text = '';
        for (let at = 0; at < bytes.length; at += 4096) text += String.fromCharCode(...bytes.subarray(at, at + 4096));
        waiting++;
        const done = () => {
          waiting--;
        };
        void send({ at: performance.now(), audio: btoa(text) }).then(done, done);
      };
      running = {
        context,
        add({ stream, track }) {
          if (track?.readyState === 'ended') return;
          // Chromium gives Web Audio only silence until a media element plays the stream: one muted sink each.
          const sink = new Audio();
          sink.muted = true;
          sink.srcObject = stream;
          void sink.play().catch(() => {});
          sinks.push(sink);
          context.createMediaStreamSource(stream).connect(track ? tracks : all);
        },
        close() {
          mixer.onaudioprocess = null;
          for (const sink of sinks) {
            sink.pause();
            sink.srcObject = null;
          }
          void context.close().catch(() => {});
        },
      };
      const own = window.cardeaVoice?.own?.();
      if (own) running.add({ stream: own });
      for (const one of heard) running.add(one);
      await context.resume();
    },
    stop() {
      running?.close();
      running = undefined;
    },
  };
}

const packet = z.strictObject({
  at: z.number().nonnegative(),
  audio: z.string().length(Math.ceil((PACKET * 2) / 3) * 4),
});

/**
 * Reads what the page hands over; anything else is left out. The page tells the time by its own clock: what it says is
 * put on this one by the quickest packet so far, so that a machine that was busy does not move the sound.
 */
export function pageSoundReader(now: () => number, heard: (samples: Int16Array, atMs: number) => void) {
  let ahead = Number.POSITIVE_INFINITY;
  return (raw: unknown): void => {
    const parsed = packet.safeParse(raw);
    if (!parsed.success) return;
    const { at, audio } = parsed.data;
    const bytes = Buffer.from(audio, 'base64');
    if (bytes.length !== PACKET * 2) return;
    ahead = Math.min(ahead, now() - at);
    heard(new Int16Array(Uint8Array.from(bytes).buffer), at + ahead);
  };
}
