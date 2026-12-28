import { WritableStream } from 'node:stream/web';
import * as rtc from '@livekit/rtc-node';
import type { LiveMedia } from '../gemini-live/runtime.js';
import { linearToMulaw, mulaw8kToPcm16k } from '../phone-audio.js';

/** Mono PCM in both directions. The RTC reader resamples before delivering 20 ms frames. */
export type JoinCaller = (
  agent: (pcm8: Int16Array) => void,
  signal: AbortSignal,
  disconnected: () => void,
) => Promise<(pcm16: Int16Array) => Promise<void>>;

/** `agentRate` is the rate the agent's audio is delivered at: 8 kHz for a phone leg, 16 kHz for the Talk page. */
export function rtcCaller(url: string, token: () => Promise<string>, agentRate = 8000): JoinCaller {
  return async (agent, signal, disconnected) => {
    const jwt = await token();
    signal.throwIfAborted();
    const room = new rtc.Room();
    room.on(rtc.RoomEvent.Disconnected, disconnected);
    room.on(rtc.RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      if (!(track instanceof rtc.RemoteAudioTrack) || participant.kind !== rtc.ParticipantKind.AGENT) return;
      const stream = new rtc.AudioStream(track, { sampleRate: agentRate, numChannels: 1, frameSizeMs: 20 });
      void stream
        .pipeTo(
          new WritableStream({
            write(frame) {
              if (frame) agent(frame.data);
            },
          }),
          { signal },
        )
        .catch(disconnected);
    });
    await room.connect(url, jwt);
    if (signal.aborted) {
      await room.disconnect();
      signal.throwIfAborted();
    }
    const source = new rtc.AudioSource(16000, 1);
    const track = rtc.LocalAudioTrack.createAudioTrack('caller', source);
    signal.addEventListener(
      'abort',
      () => {
        void room
          .disconnect()
          .finally(() => track.close(true))
          .catch(() => {});
      },
      { once: true },
    );
    const options = new rtc.TrackPublishOptions();
    options.source = rtc.TrackSource.SOURCE_MICROPHONE;
    if (!room.localParticipant) throw new Error('No local caller');
    await room.localParticipant.publishTrack(track, options);
    return (pcm) => source.captureFrame(new rtc.AudioFrame(pcm, 16000, 1, pcm.length));
  };
}

/** Install the listener synchronously so heldMedia can flush before the room joins.
 * Bound the queue to two seconds, including frames waiting for captureFrame. */
export async function phoneLeg(
  { socket, roomSound, streamId }: LiveMedia,
  join: JoinCaller,
  signal: AbortSignal,
  fail: () => void,
) {
  const queued: Buffer[] = [];
  let bytes = 0;
  let publish: Awaited<ReturnType<JoinCaller>> | undefined;
  let writing = false;
  async function pump() {
    if (writing || !publish) return;
    writing = true;
    try {
      while (!signal.aborted && queued.length) {
        const frame = queued.shift();
        if (!frame) break;
        bytes -= frame.length;
        const pcm = mulaw8kToPcm16k(frame);
        await publish(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2));
      }
    } catch {
      fail();
    } finally {
      writing = false;
    }
  }
  socket.onMessage((text) => {
    if (signal.aborted) return;
    try {
      const frame = JSON.parse(text);
      if (frame.streamId !== streamId) return socket.close(1008);
      if (frame.event === 'stop') return fail();
      if (frame.event !== 'media' || frame.media?.track !== 'inbound') return;
      const payload = frame.media.payload;
      if (typeof payload !== 'string' || payload.length > 10668) return socket.close(1008);
      const audio = Buffer.from(payload, 'base64');
      if (!audio.length || audio.length > 8000) return socket.close(1008);
      if (bytes + audio.length > 16000) return;
      queued.push(audio);
      bytes += audio.length;
      void pump();
    } catch {
      socket.close(1008);
    }
  });
  function play(pcm: Int16Array) {
    if (!socket.isOpen()) return;
    const payload = Buffer.from(pcm.map(linearToMulaw)).toString('base64');
    socket.send(
      JSON.stringify({ event: 'playAudio', media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload } }),
    );
  }
  // Mix only on the carrier side. The worker must never hear the bed.
  const mixer = await roomSound?.().catch(() => undefined);
  signal.throwIfAborted();
  if (mixer) {
    signal.addEventListener(
      'abort',
      () => {
        mixer.stop();
        // Drain the 40 ms D79 fade before stop closes a still-writable stream.
        play(mixer.bed(320));
      },
      { once: true },
    );
  }
  const capture = await join(
    (pcm) => {
      if (signal.aborted || !socket.isOpen()) return;
      play(!mixer ? pcm : pcm.some(Boolean) ? mixer.mix(pcm) : mixer.bed(pcm.length));
    },
    signal,
    fail,
  );
  // Publication may finish before the worker joins. Do not flush into an empty room.
  return () => {
    publish = capture;
    void pump();
  };
}
