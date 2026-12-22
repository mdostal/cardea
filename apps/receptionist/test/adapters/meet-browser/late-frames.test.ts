// PANT-3265: on a busy machine a real Meet call lost its sound for good because a quarter of a second of
// frames was waiting. A short delay is not a broken capture; a page that is never answered still is.
import { afterEach, expect, it, vi } from 'vitest';
import { installReceivers, toggleCapture } from '../../../src/adapters/channel/meet-browser/remote-audio.js';

afterEach(() => vi.unstubAllGlobals());

function page() {
  const packets: { failed?: boolean }[] = [];
  const answers: (() => void)[] = [];
  let processor: { connect(): void; disconnect(): void; onaudioprocess?: (event: unknown) => void } | undefined;
  let track!: (event: unknown) => void;
  class Peer {
    addEventListener(_key: string, fn: (event: unknown) => void) {
      track = fn;
    }
  }
  const top = {
    RTCPeerConnection: Peer,
    cardeaFrame: (packet: { failed?: boolean }) => {
      packets.push(packet);
      return new Promise<void>((resolve) => answers.push(resolve));
    },
  };
  vi.stubGlobal('window', Object.assign(top, { top }));
  vi.stubGlobal('location', { origin: 'https://meet.google.com' });
  vi.stubGlobal('document', { querySelectorAll: () => [] });
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal(
    'Audio',
    class {
      async play() {}
      pause() {}
    },
  );
  vi.stubGlobal(
    'AudioContext',
    class {
      async resume() {}
      async close() {}
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        const node: { onaudioprocess?: (event: unknown) => void } = this.createMediaStreamSource() as object;
        processor = node;
        return node;
      }
    },
  );
  installReceivers();
  new top.RTCPeerConnection();
  track({ track: { kind: 'audio', id: 'a', addEventListener() {} }, streams: [] });
  toggleCapture(true);
  return {
    packets,
    answers,
    frames(count: number) {
      for (let i = 0; i < count; i++)
        processor?.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(512).fill(0.5) } });
    },
  };
}

it('keeps listening through three seconds of late frames', async () => {
  const meet = page();
  meet.frames(140);
  expect(meet.packets).toHaveLength(140);
  for (const answer of meet.answers.splice(0)) answer();
  await new Promise((resolve) => setTimeout(resolve));
  meet.frames(140);
  expect(meet.packets).toHaveLength(280);
  expect(meet.packets.some((packet) => packet.failed)).toBe(false);
});

it('says that the capture failed when nothing is ever answered', () => {
  const meet = page();
  meet.frames(400);
  expect(meet.packets.at(-1)).toEqual({ failed: true });
  expect(meet.packets.length).toBeLessThan(300);
});
