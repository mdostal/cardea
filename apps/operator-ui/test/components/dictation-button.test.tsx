// Speak into a text box (PANT-3517), with a fake microphone and a fake speech-to-text behind a fake
// socket: Speak starts listening, the heard words go in the box to be changed, nothing is sent by
// itself, Stop lets go of the microphone, and a refused microphone says so. Invented text only.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Selection, SelectionProvider, ServicesProvider } from '../../src/app/services';
import {
  DICTATION_LISTENING,
  DICTATION_MISSING_LINE,
  DICTATION_NO_RECEPTIONIST,
  DICTATION_STOPPED,
  DictationButton,
  SPEAK,
  STOP_SPEAKING,
  withWords,
} from '../../src/components/DictationButton';
import { DICTATION_PATH } from '../../src/talk/dictation';
import { VOICE_HEARD_BY } from '../../src/talk/voice-state';
import { createFakeClient, type Handlers } from '../support/fake-client';
import { fakeServices } from '../support/render';

/** The fake speech-to-text: it answers the start, writes one word per audio frame, and ends on stop. */
class FakeSpeechSocket {
  static OPEN = 1;
  static all: FakeSpeechSocket[] = [];
  readyState = 0;
  binaryType = 'blob';
  sent: unknown[] = [];
  frames = 0;
  onopen?: () => void;
  onmessage?: (event: { data: unknown }) => void;
  onclose?: () => void;
  constructor(readonly url: string) {
    FakeSpeechSocket.all.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  private tell(notice: object) {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(notice) }));
  }
  send(data: unknown) {
    this.sent.push(data);
    if (data instanceof ArrayBuffer) {
      this.frames += 1;
      this.tell({ t: 'words', text: `word${this.frames}` });
      return;
    }
    const message = JSON.parse(String(data)) as { t: string };
    if (message.t === 'start') this.tell({ t: 'listening' });
    if (message.t === 'stop') {
      this.tell({ t: 'words', text: 'last' });
      this.tell({ t: 'ended' });
      queueMicrotask(() => queueMicrotask(() => this.serverClose()));
    }
  }
  serverClose() {
    this.readyState = 3;
    this.onclose?.();
  }
  close() {
    this.readyState = 3;
  }
}

let process: ((event: unknown) => void) | undefined;
let stoppedTracks = 0;
let asked = 0;
let contextsClosed = 0;
let refuse = false;

beforeEach(() => {
  process = undefined;
  stoppedTracks = 0;
  asked = 0;
  contextsClosed = 0;
  refuse = false;
  FakeSpeechSocket.all = [];
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: async () => {
        asked += 1;
        if (refuse) throw new Error('denied');
        return { getTracks: () => [{ stop: () => (stoppedTracks += 1) }] };
      },
    },
  });
  const node = () => ({ connect: () => {}, gain: { value: 1 } });
  class FakeContext {
    sampleRate = 48000;
    destination = {};
    resume = async () => {};
    close = async () => {
      contextsClosed += 1;
    };
    createMediaStreamSource = node;
    createGain = node;
    createScriptProcessor() {
      return {
        connect: () => {},
        set onaudioprocess(fn: (event: unknown) => void) {
          process = fn;
        },
      };
    }
  }
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('WebSocket', FakeSpeechSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window.navigator, 'mediaDevices');
});

/** A text box with the button beside it and a Send that only records what was sent. */
function Box({ sent }: { sent: string[] }) {
  const [text, setText] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        sent.push(text);
      }}
    >
      <label htmlFor="box">What you want</label>
      <textarea id="box" value={text} onChange={(event) => setText(event.target.value)} />
      <DictationButton slug="front-desk" onWords={(heard) => setText((now) => withWords(now, heard))} />
      <button type="submit">Send</button>
    </form>
  );
}

function renderBox(
  handlers: Handlers,
  ui = (sent: string[]) => <Box sent={sent} />,
  slug: string | null = 'front-desk',
) {
  const { client, calls } = createFakeClient(handlers);
  const services = fakeServices({ client });
  const selection: Selection = { slug, select: () => {} };
  const sent: string[] = [];
  const result = render(
    <ServicesProvider services={services}>
      <SelectionProvider selection={selection}>{ui(sent)}</SelectionProvider>
    </ServicesProvider>,
  );
  return { ...result, sent, calls };
}

const frame = { inputBuffer: { getChannelData: () => new Float32Array(1024).fill(0.1) } };
const ready: Handlers = { 'talk.voice': () => ({ configured: true, heard_by: 'google' }) };

it('says who hears the voice first, then Speak, words in the box, Stop; nothing is sent by itself', async () => {
  const { sent } = renderBox(ready);
  await screen.findByText(VOICE_HEARD_BY.google);
  expect(asked).toBe(0);

  fireEvent.click(screen.getByRole('button', { name: SPEAK }));
  await screen.findByText(DICTATION_LISTENING);
  expect(asked).toBe(1);
  const socket = FakeSpeechSocket.all[0] as FakeSpeechSocket;
  expect(socket.url.endsWith(DICTATION_PATH)).toBe(true);
  expect(socket.url).not.toContain('test-token');
  expect(JSON.parse(socket.sent[0] as string)).toEqual({ t: 'start', token: 'test-token', receptionist: 'front-desk' });
  expect(screen.getByRole('button', { name: STOP_SPEAKING }).getAttribute('aria-pressed')).toBe('true');

  // 1024 samples at 48 kHz make 512 at 24 kHz: one whole 20 ms frame of 960 bytes, the rest waits.
  act(() => process?.(frame));
  expect((socket.sent.slice(1) as ArrayBuffer[]).map((b) => b.byteLength)).toEqual([960]);
  await waitFor(() => expect((screen.getByLabelText('What you want') as HTMLTextAreaElement).value).toBe('word1'));

  // The words can be changed before Send.
  fireEvent.change(screen.getByLabelText('What you want'), { target: { value: 'my word1' } });
  fireEvent.click(screen.getByRole('button', { name: STOP_SPEAKING }));
  expect(stoppedTracks).toBe(1);
  expect(contextsClosed).toBe(1);
  expect(JSON.parse(socket.sent.at(-1) as string)).toEqual({ t: 'stop' });
  // After Stop no more sound goes out, and the last words still arrive.
  act(() => process?.(frame));
  expect(socket.sent.filter((s) => s instanceof ArrayBuffer)).toHaveLength(1);
  await waitFor(() =>
    expect((screen.getByLabelText('What you want') as HTMLTextAreaElement).value).toBe('my word1 last'),
  );
  await screen.findByRole('button', { name: SPEAK });
  expect(sent).toEqual([]);

  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(sent).toEqual(['my word1 last']);
});

it('a refused microphone says so, opens no socket, and Speak can be tried again', async () => {
  refuse = true;
  renderBox(ready);
  fireEvent.click(await screen.findByRole('button', { name: SPEAK }));
  await screen.findByText(DICTATION_STOPPED.microphone as string);
  expect(FakeSpeechSocket.all).toHaveLength(0);
  expect((screen.getByRole('button', { name: SPEAK }) as HTMLButtonElement).disabled).toBe(false);
});

it('leaving the page lets go of the microphone', async () => {
  const { unmount } = renderBox(ready);
  fireEvent.click(await screen.findByRole('button', { name: SPEAK }));
  await screen.findByText(DICTATION_LISTENING);
  unmount();
  expect(stoppedTracks).toBe(1);
  expect((FakeSpeechSocket.all[0] as FakeSpeechSocket).readyState).toBe(3);
});

it('with speech-to-text not running, the server says so and the page says it', async () => {
  vi.stubGlobal(
    'WebSocket',
    class extends FakeSpeechSocket {
      override send(data: unknown) {
        this.sent.push(data);
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ t: 'unavailable' }) }));
      }
    },
  );
  renderBox(ready);
  fireEvent.click(await screen.findByRole('button', { name: SPEAK }));
  await screen.findByText(DICTATION_STOPPED.unavailable as string);
  expect(stoppedTracks).toBe(1);
});

it('with no speech-to-text set up, or no receptionist, the button says what is missing', async () => {
  const { unmount } = renderBox({ 'talk.voice': () => ({ configured: false, missing: 'speech_key' }) });
  await screen.findByText(DICTATION_MISSING_LINE.speech_key);
  expect(screen.queryByRole('button', { name: SPEAK })).toBeNull();
  unmount();

  renderBox(ready, (sent) => <NoSlugBox sent={sent} />, null);
  expect(screen.getByText(DICTATION_NO_RECEPTIONIST)).toBeTruthy();
  expect(asked).toBe(0);
});

function NoSlugBox({ sent }: { sent: string[] }) {
  void sent;
  return <DictationButton slug={null} onWords={() => {}} />;
}

it('adds heard words after what is already in the box', () => {
  expect(withWords('', 'hello')).toBe('hello');
  expect(withWords('book', ' a call ')).toBe('book a call');
  expect(withWords('book ', 'a call')).toBe('book a call');
  expect(withWords('book', '  ')).toBe('book');
});

it('does not offer Speak when voice readiness could not be checked', async () => {
  const check = vi.fn().mockRejectedValue(new Error('offline'));
  await act(async () => {
    renderBox({ 'talk.voice': check });
  });
  expect(check).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: SPEAK })).toBeNull();
  expect(asked).toBe(0);
});
