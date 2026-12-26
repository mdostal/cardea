// Speak into a text box (PANT-3517): dictation, not a conversation. The microphone goes to the
// operator listener as 24 kHz mono PCM over one same-origin WebSocket (`/api/v1/ui/dictation`), the
// install's own speech-to-text writes it down, and the words come back to be put in the box. Nothing
// is sent anywhere else and no sound is kept: frames go out as they are heard and are not stored here.
//
// As with Talk by voice, the signed-in session's token goes in the socket's first message, never in
// its address.

import { toPcm16 } from './voice';

export const DICTATION_PATH = '/api/v1/ui/dictation';
export const DICTATION_RATE = 24000;
/** Microphone audio is sent in 20 ms frames (960 bytes each). */
const FRAME_SAMPLES = 480;

/** What the server tells the page; `failed` is this side's own (no microphone, the socket broke). */
export type DictationNotice =
  | { t: 'listening' }
  | { t: 'words'; text: string }
  | { t: 'ended' }
  | { t: 'refused' }
  | { t: 'busy' }
  | { t: 'unavailable' }
  | { t: 'failed'; why: 'microphone' | 'connection' };

export interface DictationOptions {
  slug: string;
  token: string;
  onNotice(notice: DictationNotice): void;
}

export interface DictationHandle {
  /** Stops listening: the microphone is let go at once, and the last words still come back. */
  stop(): void;
  /** Lets go of everything now, with no more words (leaving the page). */
  close(): void;
}

export function dictationSocketUrl(location: Pick<Location, 'protocol' | 'host'>): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${DICTATION_PATH}`;
}

export function startDictation({ slug, token, onNotice }: DictationOptions): DictationHandle {
  let done = false;
  let stopping = false;
  let socket: WebSocket | undefined;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;

  const releaseMicrophone = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
    void context?.close().catch(() => {});
    context = undefined;
  };
  const finish = (notice?: DictationNotice) => {
    if (done) return;
    done = true;
    releaseMicrophone();
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close(1000);
    if (notice) onNotice(notice);
  };

  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch {
      return finish({ t: 'failed', why: 'microphone' });
    }
    if (done || stopping) {
      releaseMicrophone();
      return finish({ t: 'ended' });
    }
    try {
      context = new AudioContext({ sampleRate: DICTATION_RATE });
    } catch {
      context = new AudioContext();
    }
    void context.resume().catch(() => {});
    const rate = context.sampleRate;
    const input = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(1024, 1, 1);
    const mute = context.createGain();
    mute.gain.value = 0;
    input.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);

    const open = new WebSocket(dictationSocketUrl(window.location));
    socket = open;
    open.binaryType = 'arraybuffer';
    let live = false;
    let held = new Int16Array(0);
    processor.onaudioprocess = (event) => {
      if (!live || stopping || open.readyState !== WebSocket.OPEN) return;
      const pcm = toPcm16(event.inputBuffer.getChannelData(0), rate, DICTATION_RATE);
      const joined = new Int16Array(held.length + pcm.length);
      joined.set(held);
      joined.set(pcm, held.length);
      let at = 0;
      for (; at + FRAME_SAMPLES <= joined.length; at += FRAME_SAMPLES) {
        open.send(joined.slice(at, at + FRAME_SAMPLES).buffer);
      }
      held = joined.slice(at);
    };
    open.onopen = () => open.send(JSON.stringify({ t: 'start', token, receptionist: slug }));
    open.onmessage = (event: MessageEvent) => {
      if (done || typeof event.data !== 'string') return;
      let notice: DictationNotice | undefined;
      try {
        notice = JSON.parse(event.data) as DictationNotice;
      } catch {
        return;
      }
      if (notice.t === 'listening') {
        live = true;
        if (stopping) open.send(JSON.stringify({ t: 'stop' }));
        else onNotice({ t: 'listening' });
      } else if (notice.t === 'words' && typeof notice.text === 'string') {
        if (notice.text.trim()) onNotice({ t: 'words', text: notice.text });
      } else if (notice.t === 'ended' || notice.t === 'refused' || notice.t === 'busy' || notice.t === 'unavailable') {
        // `ended` arrives as soon as stop is heard; the socket stays a moment for the last words.
        if (notice.t === 'ended') releaseMicrophone();
        else finish({ t: notice.t });
      }
    };
    open.onclose = () => finish(live ? { t: 'ended' } : { t: 'failed', why: 'connection' });
  })();

  return {
    stop() {
      if (done || stopping) return;
      stopping = true;
      releaseMicrophone();
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: 'stop' }));
      else if (!socket) finish({ t: 'ended' });
    },
    close() {
      finish();
    },
  };
}
