// Serialized into the top-level Meet document. No capture from local senders or the virtual mic.
interface Track {
  kind: string;
  id: string;
  addEventListener(event: string, fn: () => void): void;
}
interface Stream {
  id: string;
  getAudioTracks(): Track[];
}
interface Tile {
  srcObject?: Stream;
  closest(selector: string): Tile | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): { textContent: string | null } | null;
}
interface Node {
  readonly numberOfOutputs?: number;
  connect(target: unknown, output?: number): void;
  disconnect(): void;
}
declare const Audio: new () => {
  muted: boolean;
  srcObject: Stream | null;
  play(): Promise<void>;
  pause(): void;
};
declare const document: { querySelectorAll(selector: string): ArrayLike<Tile> };
declare const location: { origin: string };
declare const MediaStream: new (tracks: Track[]) => Stream;
declare const AudioContext: new (opts: {
  sampleRate: number;
}) => {
  resume(): Promise<void>;
  close(): Promise<void>;
  destination: Node;
  createMediaStreamSource(stream: Stream): Node;
  createScriptProcessor(
    size: number,
    inputs: number,
    outputs: number,
  ): Node & {
    onaudioprocess?: (event: { inputBuffer: { getChannelData(channel: number): Float32Array } }) => void;
  };
};
declare const window: {
  top: unknown;
  RTCPeerConnection: new (
    ...args: unknown[]
  ) => {
    addEventListener(event: 'track', fn: (event: { track: Track; streams: Stream[] }) => void): void;
  };
  AudioWorkletNode?: new (
    context: { createMediaStreamDestination(): { stream: Stream } },
    name: string,
    options?: unknown,
  ) => Node;
  cardeaFrame(packet: unknown): Promise<void>;
  cardeaCapture?: (enabled: boolean | 'pause') => void;
};

export function installReceivers() {
  if (location.origin !== 'https://meet.google.com' || window !== window.top || !window.RTCPeerConnection) return;
  const context = new AudioContext({ sampleRate: 24000 });
  const tracks = new Map<Track, { start(): void; cleanup(): void }>();
  let enabled = false;
  let failed = false;
  let serial = 0;
  let decodes = false;
  // Frames on their way to Cardea, about five seconds of them. A busy machine is late for a moment; it is not deaf.
  const lateFrames = 240;
  const stop = () => {
    enabled = false;
    failed = true;
    for (const receiver of tracks.values()) receiver.cleanup();
    void context.close().catch(() => {});
  };
  const fail = () => {
    if (enabled) void window.cardeaFrame({ failed: true }).catch(() => {});
    stop();
  };
  window.cardeaCapture = (on) => {
    if (!on) return stop();
    if (on === 'pause') {
      enabled = false;
      return;
    }
    enabled = true;
    if (failed) return fail();
    void context.resume().catch(fail);
    for (const receiver of tracks.values()) receiver.start();
  };

  function speaker(track: Track, streams: Stream[]) {
    const matches = Array.from(document.querySelectorAll('audio, video, [data-track-id], [data-stream-id]')).filter(
      (el) =>
        el.getAttribute('data-track-id') === track.id ||
        streams.some((s) => s.id === el.getAttribute('data-stream-id') || s.id === el.srcObject?.id) ||
        el.srcObject?.getAudioTracks?.().includes(track),
    );
    // A stream can be shared. Never assign the loudest attendee to every
    // receiver, or choose the first of multiple possible owners.
    const tiles = new Set(
      matches.map((el) => el.closest('[data-participant-id], [data-speaker-name]')).filter(Boolean),
    );
    if (tiles.size !== 1) return;
    const [owner] = tiles;
    return (
      owner?.getAttribute('data-speaker-name') ||
      owner?.querySelector('[data-self-name], [data-speaker-name]')?.textContent
    )
      ?.trim()
      .slice(0, 120);
  }

  function tap(track: Track, streams: Stream[], decoded = false) {
    if (failed || track.kind !== 'audio' || tracks.has(track)) return;
    const id = ++serial;
    const stream = new MediaStream([track]);
    const source = context.createMediaStreamSource(stream);
    // Chromium can receive RTP while delivering only zeroes to Web Audio until a media
    // element plays the track. Keep one muted sink per receiver, independent of Meet's tiles.
    const sink = new Audio();
    sink.muted = true;
    const start = () => {
      if (sink.srcObject) return;
      sink.srcObject = stream;
      void sink.play().catch(() => {
        if (tracks.has(track)) fail();
      });
    };
    // A silent output keeps the graph pulled without feeding the captured audio back into Meet.
    const processor = context.createScriptProcessor(512, 1, 1);
    source.connect(processor);
    processor.connect(context.destination);
    let pending = 0;
    let name: string | undefined;
    let refresh = 0;
    processor.onaudioprocess = ({ inputBuffer }) => {
      // Once the page decodes for itself, the receivers' own tracks are silent or a duplicate.
      if (!enabled || (decodes && !decoded)) return;
      try {
        if (pending >= lateFrames) return fail();
        const at = performance.now();
        const pcm = Int16Array.from(inputBuffer.getChannelData(0), (x) =>
          Math.round(Math.max(-1, Math.min(1, x)) * 32767),
        );
        if (at >= refresh && pcm.some((x) => Math.abs(x) > 500)) {
          name = speaker(track, streams);
          refresh = at + 250;
        }
        pending++;
        const audio = btoa(String.fromCharCode(...new Uint8Array(pcm.buffer)));
        void window.cardeaFrame({ id, name, at, audio }).then(() => {
          pending--;
        }, fail);
      } catch {
        fail();
      }
    };
    const cleanup = () => {
      if (!tracks.delete(track)) return;
      sink.pause();
      sink.srcObject = null;
      source.disconnect();
      processor.disconnect();
    };
    tracks.set(track, { start, cleanup });
    if (enabled) start();
    track.addEventListener('ended', () => {
      cleanup();
      if (enabled) void window.cardeaFrame({ id, ended: true }).catch(fail);
    });
  }
  // Meet takes the encoded audio off its receivers (createEncodedStreams) and decodes it in an audio
  // worklet of its own, so their tracks carry only silence. Listen where that decoder puts the sound: on
  // each of its outputs, one for each voice heard at once.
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
              for (const track of out.stream.getAudioTracks()) tap(track, [], true);
            }
          } catch {
            fail();
          }
        return node;
      },
    });
  window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
    construct(target, args, newTarget) {
      const peer = Reflect.construct(target, args, newTarget);
      peer.addEventListener('track', ({ track, streams }: { track: Track; streams: Stream[] }) => {
        try {
          tap(track, streams);
        } catch {
          fail();
        }
      });
      return peer;
    },
  });
}

export function toggleCapture(on: boolean | 'pause') {
  if (!window.cardeaCapture) return false;
  window.cardeaCapture(on);
  return true;
}
