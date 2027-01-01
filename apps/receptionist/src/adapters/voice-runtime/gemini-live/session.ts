// One Gemini Live call (PANT-2921, grill L1 to L14): the phone's raw audio on one side, a Live session
// on the other, and the conversation's realtime governor between them. Live hears the caller and
// speaks; Cardea holds every byte Live says and lets it reach the caller only through the speech gate.
//
// - A meeting supplies 16 kHz PCM and receives 24 kHz PCM directly through the same gate.
// - Caller audio (8 kHz mu-law) goes to Live as 16 kHz PCM. Live's audio (24 kHz PCM) comes back as
//   8 kHz mu-law into a gate per response, which releases it as far as the guarded transcript covers.
//   Released audio is paced to the phone at the speed it plays, so a cut is silence at once (L2).
// - Every transcript piece, finished reply, heard turn, function call and usage report goes to the
//   governor, and its answer is carried out here: a refusal cuts the response (`clearAudio`, the rest
//   of that response id dropped) and speaks the refusal line; an end or hand-off closes the call.
// - Lines that must be said word for word (the opening line, refusals, function lines, operator lines,
//   the wait line) are spoken by the TTS voice, and Live is told with a model-role turn (L5).
// - Barge-in: Live's `interrupted` clears the phone and keeps only what the caller heard (L13).
// - A second refusal in one Live session restarts it once with fresh instructions and a typed notice,
//   never the transcript; after that restart the next refusal ends the call with a message (L2).
// - `goAway`, a settings change and an operator's release open a new session at a turn boundary,
//   with the history as `clientContent` (L9, L12, L14). An operator's `take` closes Live: no frame
//   goes to Google until `release`.
// - Screening progress (PANT-3009): the governor's notice (which questions are answered, which were
//   let go, by id only) goes to Live as a `clientContent` notice at the start of every session, after
//   its history, and at the turn boundary after every reply: never while Live speaks, because a client
//   turn cuts what Live is generating. A reply that goes on to ask a question the screening holds back
//   gets a `cut` verdict: it is cut as a refusal cuts, and nothing is said instead; the turn ends.
//
// Trust boundary: the caller's words are `origin: "party"` parts and nothing else; the instructions
// come from the host; function arguments are the governor's to check.
import type { ContactRef, RealtimeFunctionResult, RealtimeVerdict, Turn } from '@cardea/conversation';
import {
  type LiveConversation,
  NEVER_SILENT_LINES,
  type RuntimeEvent,
  WAIT_LINE_AFTER_MS,
  waitLines,
  closingWords as wordsToCloseWith,
} from '../../../contracts/index.js';
import { type HandoffData, HandoffDataSchema } from '../carrier-speech/codec.js';
import {
  handoffFor,
  OPERATOR_FORWARD,
  type RelayEnd,
  type RelayLog,
  type RelayTimers,
} from '../carrier-speech/session.js';
import { MULAW_BYTES_PER_MS, mulaw8kToPcm16k, pcm24kToMulaw8k } from '../phone-audio.js';
import { type GateMode, ResponseGate } from './gate.js';
import type { LiveEvent, LiveFrames, LiveHistoryLine, LiveWire } from './wire.js';

/** The phone's media stream as the channel hands it over (Plivo's bidirectional stream). */
export interface MediaSocket {
  onMessage(cb: (text: string) => void): void;
  onClose(cb: () => void): void;
  send(text: string): void;
  close(code: number): void;
  isOpen(): boolean;
}

/** One connection to Live: text frames both ways. */
/** Node-side meeting transport. Audio is mono PCM16 at 16 kHz in and 24 kHz out. */
export interface PcmMedia extends Pick<MediaSocket, 'onClose' | 'close' | 'isOpen'> {
  onInput(
    audio: (pcm: Buffer) => void,
    interrupt: () => void,
    addressed: (text: string, before?: readonly string[]) => void,
  ): void;
  play(pcm: Buffer): void;
  clear(): void;
  synthesize(text: string, signal: AbortSignal): Promise<Buffer>;
}

export interface LiveSocket {
  onMessage(cb: (text: string) => void): void;
  /** Told once the socket closed, with the close code and the server's reason when it gave them. */
  onClose(cb: (code?: number, reason?: string) => void): void;
  send(text: string): void;
  close(): void;
}

export type LiveConnect = (url: string, headers: Readonly<Record<string, string>>) => LiveSocket;

/** A speech-to-text listener for the caller while an operator holds the call (Live is closed then). */
export type CallerListen = (
  receive: (text: string, last: boolean) => void,
  fail: () => void,
) => { audio(bytes: Buffer): void; close(): void };

/** What a host gives a speech-to-speech session besides the governor: the fixed instructions. */
export interface RealtimeSetupSource {
  /** The rules, then the persona and flair, fenced and capped: Live's instructions for every session of this call. */
  readonly realtimeInstructions?: string;
}

export interface LiveSessionOptions {
  streamId: string;
  contact: ContactRef;
  conversation: LiveConversation & RealtimeSetupSource;
  media: MediaSocket | PcmMedia;
  /** A wire per Live session: the SDK's config, events and frames. */
  wire(): Promise<LiveWire>;
  connect: LiveConnect;
  voice: string;
  gate: GateMode;
  /** Speaks a line in the TTS voice, as 8 kHz mu-law. */
  speak(text: string, signal: AbortSignal): Promise<Buffer>;
  /** The caller's words while an operator holds the call; absent, a takeover has no transcript. */
  listen?: CallerListen;
  clock: { now(): number };
  timers: RelayTimers;
  onEvent(e: RuntimeEvent): void;
  log?: RelayLog;
}

export interface LiveCallSession {
  readonly sessionId: string;
  readonly done: Promise<RelayEnd>;
  /** The kill path: cuts at once, speaks `speak` if given, ends. Idempotent; resolves without waiting on Live or TTS. */
  terminate(reasonCode: string, opts?: { speak?: string }): Promise<void>;
  /** Speaks a line now in the TTS voice. Throws once the call has ended. */
  speak(text: string): void;
  /** Ends with a forward hand-off for a configured target id. Throws once the call has ended. */
  handOff(targetId: string, opts?: { speak?: string }): void;
  /** An operator holds the call: Live is closed and hears nothing until `release`. */
  take(): void;
  /** The operator let go: a new Live session opens with the history. */
  release(): void;
  /** Settings changed: the Live session restarts at the next turn boundary. */
  restart(): void;
}

/** How often audio is paced out and deadlines are checked. */
export const PUMP_MS = 20;
/** How often the governor checks silence and duration. */
export const TICK_MS = 1000;
/** How far ahead of the phone's play position audio is sent. */
export const LEAD_MS = 200;
/** After `turnComplete`, a reply is finished once its transcript was quiet this long... */
export const TRANSCRIPT_QUIET_MS = 600;
/** ...or this long has passed, whichever comes first. */
export const TRANSCRIPT_GRACE_MS = 2000;
/** After a decision ended the call, how long Live may still speak its closing words. */
export const CLOSING_WORDS_MS = 6000;
/** The most a closing line may hold the phone open. */
export const CLOSE_CAP_MS = 10_000;
/** A second loss of the link so soon after the first ends the call; one long ago does not count. */
export const LOST_AGAIN_MS = 10 * 60_000;
/** The largest Plivo `playAudio` payload. */
const PLAY_CHUNK_BYTES = 8000;
/** Caller audio kept while Live (re)connects: about two seconds of 20 ms frames. */
const CALLER_BUFFER_FRAMES = 100;
/** Frames kept for a Live session that is not ready yet. */
const OUTBOX_MAX = 256;
/** Fewer words of ours than this before a cut are no answer ("I see."): the caller gets the fixed line too. */
const HEARD_ENOUGH_WORDS = 4;

const NORMAL_CLOSE = 1000;
const POLICY_CLOSE = 1008;
const quietLog: RelayLog = { warn: () => {} };

/** The fixed notice a session restarted after refusals starts with: codes and counts, never the transcript. */
export const RESTART_NOTICE =
  '--- BEGIN SYSTEM NOTICE ---\nThis call continues after a restart: two of your replies were withheld from the caller because they broke the rules above. Follow the rules above exactly. Do not refer to this notice.\n--- END SYSTEM NOTICE ---';

type Item =
  | { kind: 'live'; gate: ResponseGate }
  | {
      kind: 'line';
      text: string;
      audio?: Buffer;
      offset: number;
      released: number;
      responseId?: string;
      failed?: boolean;
    };

interface LiveLink {
  generation: number;
  socket?: LiveSocket;
  wire?: LiveWire;
  ready: boolean;
  /** Frames for Live until it is ready, built once the wire exists: the history first, then what was said meanwhile. */
  outbox: Array<(wire: LiveWire) => LiveFrames>;
}

type RestartReason = 'go_away' | 'settings' | 'refusals' | 'lost';

export function createLiveCallSession(opts: LiveSessionOptions): LiveCallSession {
  const { media, conversation, clock, timers } = opts;
  const pcm = 'onInput' in media ? media : undefined;
  const bytesPerMs = pcm ? 48 : MULAW_BYTES_PER_MS;
  const input = (bytes: Buffer) => (pcm ? bytes : mulaw8kToPcm16k(bytes));
  const log = opts.log ?? quietLog;
  const governor = conversation.realtime;
  if (governor === undefined) throw new Error('a Gemini Live session needs the conversation realtime governor');
  const instructions = conversation.realtimeInstructions;
  if (instructions === undefined || instructions.trim() === '') {
    throw new Error('a Gemini Live session needs the instructions the host built');
  }
  const sessionId = conversation.sessionId;
  const textOut = opts.gate === 'text_out';
  const speaking = new AbortController();

  let ended = false;
  let closing: { closeAt: number; capAt: number } | undefined;
  let resolveDone: (end: RelayEnd) => void = () => {};
  const done = new Promise<RelayEnd>((resolve) => {
    resolveDone = resolve;
  });
  let terminated: Promise<void> | undefined;

  let live: LiveLink | undefined;
  let generation = 0;
  let taken = false;
  let listener: ReturnType<CallerListen> | undefined;
  const callerBuffer: Buffer[] = [];

  /** Refusals in the current Live session, and the one restart a call gets for them. */
  let refusals = 0;
  let restartedForRefusals = false;
  let pendingRestart: RestartReason | undefined;
  let lostAt: number | undefined;

  const gates = new Map<string, ResponseGate>();
  const dropped = new Set<string>();
  /** The response Live is producing now; Live's ids restart with every session, so they are keyed by session. */
  let open: { key: string; quietSince: number; completeAt?: number } | undefined;
  let heardPending: { itemId: string; text: string } | undefined;
  let closingWords: number | undefined;
  /** A turn ended since the last notice went to Live: the next boundary sends one. */
  let noticeDue = false;
  /** A new response is starting: the boundary of the one before it is no moment to send Live a turn. */
  let starting = false;

  const history: LiveHistoryLine[] = [];
  const queue: Item[] = [];
  let playheadAt = clock.now();
  /** When the last of the model's own speech sent to the phone has played. */
  let livePlayheadAt = 0;
  const waits = waitLines();
  let waitLineAt: number | undefined;

  const emit = (event: RuntimeEvent): void => {
    try {
      opts.onEvent(event);
    } catch (error) {
      log.warn({ err: (error as Error).message }, 'runtime event handler threw');
    }
  };

  const sendMedia = (frame: object): void => {
    if (!media.isOpen() || !('send' in media)) return;
    try {
      media.send(JSON.stringify(frame));
    } catch (error) {
      log.warn({ err: (error as Error).message }, 'media send failed');
    }
  };

  const clearPhone = (): void => {
    if (pcm) pcm.clear();
    else sendMedia({ event: 'clearAudio', streamId: opts.streamId });
    playheadAt = clock.now();
    livePlayheadAt = 0;
  };

  /** Sends a frame to the current Live session, or keeps it until that session is ready. */
  const sendLive = (make: (wire: LiveWire) => LiveFrames): void => {
    if (live === undefined || taken) return;
    if (live.ready && live.socket && live.wire) {
      const frames = make(live.wire);
      if (frames === undefined) return;
      try {
        for (const frame of typeof frames === 'string' ? [frames] : frames) live.socket.send(frame);
      } catch (error) {
        log.warn({ err: (error as Error).message }, 'live send failed');
      }
    } else if (live.outbox.length < OUTBOX_MAX) live.outbox.push(make);
  };

  /** The screening notice, as it stands when the frame is sent; nothing when the governor has none. */
  const noticeFrame = (wire: LiveWire): string | undefined => {
    const text = governor.notice();
    return text === undefined ? undefined : wire.notice(text);
  };

  const sendNotice = (): void => {
    noticeDue = false;
    sendLive(noticeFrame);
  };

  const keyOf = (responseId: string): string => `${live?.generation ?? generation}:${responseId}`;

  // The SDK keeps a transcript that comes after `turnComplete` on the turn it closed, so the first
  // words of the next reply can arrive under the id of a reply that is over. Such words start a new
  // response here, and the next reply id Live uses is folded into it.
  /** Responses whose turn Live completed (or cut) and Cardea finished or dropped. */
  const over = new Set<string>();
  const aliases = new Map<string, string>();
  let early: string | undefined;
  let nextEarly = 0;

  /** The response a piece belongs to; `starts` is true for words, which may begin the next reply. */
  const responseKey = (responseId: string, starts: boolean): string => {
    const raw = keyOf(responseId);
    const key = aliases.get(raw) ?? raw;
    if (over.has(key)) {
      if (!starts) return key;
      const next = `${raw}~${++nextEarly}`;
      aliases.set(raw, next);
      early = next;
      return next;
    }
    if (key === raw && early !== undefined && !gates.has(raw) && !dropped.has(raw)) {
      const adopted = early;
      early = undefined;
      aliases.set(raw, adopted);
      return adopted;
    }
    return key;
  };

  // ---- Speaking -------------------------------------------------------------------------------

  /** Queues a line in the TTS voice; it plays in order with Live's audio. */
  const sayLine = (text: string, responseId?: string): void => {
    const line = text.trim();
    if (line === '') return;
    const item: Item = { kind: 'line', text: line, offset: 0, released: 0, ...(responseId ? { responseId } : {}) };
    queue.push(item);
    opts
      .speak(line, speaking.signal)
      .then((audio) => {
        item.audio = audio;
        pump();
      })
      .catch((error: unknown) => {
        item.failed = true;
        log.warn({ err: (error as Error)?.message }, 'a line could not be spoken');
        pump();
      });
  };

  /** A fixed line the caller hears instead of Live: spoken, kept, and Live is told it was said. */
  const sayFixed = (line: string): void => {
    sayLine(line);
    history.push({ role: 'model', text: line });
    sendLive((wire) => wire.said(line));
  };

  const playChunk = (bytes: Buffer): void => {
    if (pcm) pcm.play(bytes);
    else
      for (let at = 0; at < bytes.length; at += PLAY_CHUNK_BYTES) {
        sendMedia({
          event: 'playAudio',
          media: {
            contentType: 'audio/x-mulaw',
            sampleRate: 8000,
            payload: bytes.subarray(at, at + PLAY_CHUNK_BYTES).toString('base64'),
          },
        });
      }
    playheadAt = Math.max(playheadAt, clock.now()) + bytes.length / bytesPerMs;
    governor.observe({ type: 'activity' });
  };

  /** Releases audio at the pace it plays (all at once while closing), as far as each gate allows. */
  const pump = (): void => {
    const now = clock.now();
    // A phone that went quiet gives no credit: at most `LEAD_MS` is ever ahead of what it plays.
    let budget = closing
      ? Number.POSITIVE_INFINITY
      : Math.max(0, now + LEAD_MS - Math.max(playheadAt, now)) * bytesPerMs;
    if (pcm && Number.isFinite(budget)) budget = 2 * Math.floor(budget / 2);
    while (budget > 0 && queue.length > 0) {
      const head = queue[0] as Item;
      if (head.kind === 'live') {
        const chunk = head.gate.take(Number.isFinite(budget) ? budget : head.gate.received);
        if (chunk.length > 0) {
          playChunk(chunk);
          livePlayheadAt = playheadAt;
          budget -= chunk.length;
          continue;
        }
        if (head.gate.drained() || closing) {
          queue.shift();
          continue;
        }
        break; // The gate holds the rest back for now.
      }
      if (head.failed) {
        queue.shift();
        continue;
      }
      if (head.audio === undefined) break; // Still being spoken by TTS.
      const piece = head.audio.subarray(
        head.offset,
        head.offset + (Number.isFinite(budget) ? budget : head.audio.length),
      );
      if (piece.length > 0) {
        playChunk(piece);
        head.offset += piece.length;
        head.released += piece.length;
        budget -= piece.length;
      }
      if (head.offset >= head.audio.length) queue.shift();
    }
  };

  // ---- Live sessions -------------------------------------------------------------------------

  const closeLive = (): void => {
    const link = live;
    live = undefined;
    open = undefined;
    early = undefined;
    waitLineAt = undefined;
    // What they said last, before the line went (PANT-4295): kept, whoever ended it, and never answered here.
    const last = heardPending?.text.trim() ?? '';
    heardPending = undefined;
    if (last !== '') {
      const turn = partyTurn([Object.freeze({ type: 'text', text: last, origin: 'party' })]);
      if (governor.observe({ type: 'heard', turn }).verdict === 'drop') conversation.lastWords?.(last);
      else history.push({ role: 'user', text: last });
    }
    try {
      link?.socket?.close();
    } catch {
      // Already closed.
    }
  };

  const openLive = (withHistory: boolean, notice: boolean): void => {
    if (ended || taken) return;
    closeLive();
    const link: LiveLink = { generation: ++generation, ready: false, outbox: [] };
    live = link;
    if (withHistory) {
      const lines = history.map((line) => ({ ...line }));
      link.outbox.push((wire) => wire.history(lines));
    }
    // Where the screening stands goes with every session, after its history (ids only, never the transcript).
    link.outbox.push(noticeFrame);
    noticeDue = false;
    refusals = 0;
    // Right after the receptionist spoke, the wait line comes before the silence since its last audio
    // is longer than the limit (one pump step early, so a late step cannot stretch it); after a longer
    // quiet (the caller was talking), it comes the limit from now.
    const now = clock.now();
    const quiet = waits.after(WAIT_LINE_AFTER_MS);
    const afterAudio = playheadAt + quiet - PUMP_MS;
    waitLineAt = afterAudio > now ? afterAudio : now + quiet;
    void (async () => {
      let wire: LiveWire;
      try {
        wire = await opts.wire();
      } catch (error) {
        log.warn({ err: (error as Error).message }, 'the Live connection could not be prepared');
        if (live === link) lost();
        return;
      }
      if (live !== link) return;
      link.wire = wire;
      let socket: LiveSocket;
      try {
        socket = opts.connect(wire.url, wire.headers);
      } catch (error) {
        log.warn({ err: (error as Error).message }, 'the Live connection failed');
        if (live === link) lost();
        return;
      }
      link.socket = socket;
      const parse = wire.parser();
      socket.onMessage((text) => {
        if (live !== link || ended) return;
        for (const event of parse(text)) {
          if (live !== link || ended) return;
          onLive(event);
        }
      });
      socket.onClose((code, reason) => {
        // Google says why it closed a session (a refused setup is code 1007 with the cause); keep it in the log.
        if (code !== undefined && code !== 1000) log.warn({ code, reason }, 'Live closed the session');
        if (live === link && !ended && !taken) lost();
      });
      socket.send(
        wire.setup({
          instructions: notice ? `${instructions}\n\n${RESTART_NOTICE}` : instructions,
          voice: opts.voice,
          functions: governor.functions,
          textOut,
        }),
      );
    })();
  };

  /** Live went away on its own: reopen with the history; again within ten minutes, give up with the failure line. */
  const lost = (): void => {
    if (ended) return;
    // One loss is mended; a second soon after it is a link that does not hold. A loss long ago says nothing.
    if (lostAt !== undefined && clock.now() - lostAt < LOST_AGAIN_MS) {
      closeCall(NEVER_SILENT_LINES.failure, { v: 1, kind: 'end' }, 'error', 'live_lost');
      return;
    }
    lostAt = clock.now();
    openLive(true, false);
  };

  const onReady = (): void => {
    if (!live) return;
    live.ready = true;
    waitLineAt = undefined;
    for (const make of live.outbox.splice(0)) sendLive(make);
    for (const bytes of callerBuffer.splice(0)) sendLive((wire) => wire.audio(input(bytes)));
  };

  /** Restarts at the next turn boundary: now when no response is open. */
  const requestRestart = (reason: RestartReason): void => {
    if (ended) return;
    pendingRestart = reason === 'refusals' || pendingRestart === undefined ? reason : pendingRestart;
    if (open === undefined) restartNow();
  };

  const restartNow = (): void => {
    const reason = pendingRestart;
    pendingRestart = undefined;
    if (reason === undefined || ended || taken) return;
    if (reason === 'refusals') {
      restartedForRefusals = true;
      openLive(false, true);
    } else openLive(true, false);
  };

  // ---- Governor answers ----------------------------------------------------------------------

  const dropResponse = (key: string): void => {
    dropped.add(key);
    const gate = gates.get(key);
    gates.delete(key);
    let heard = gate !== undefined && gate.released > 0;
    for (let i = queue.length - 1; i >= 0; i--) {
      const item = queue[i] as Item;
      if (item.kind === 'live' && item.gate.responseId === key) queue.splice(i, 1);
      else if (item.kind === 'line' && item.responseId === key) {
        if (item.released > 0) heard = true;
        queue.splice(i, 1);
      }
    }
    if (heard) clearPhone();
    if (open?.key === key) open = undefined;
  };

  const outcomeHandoff = (): HandoffData => handoffFor(governor.outcome());

  /** Carries out what the governor answered. `key` is the response it was about, if any. */
  const carryOut = (verdict: RealtimeVerdict, key?: string): void => {
    switch (verdict.verdict) {
      case 'allow':
        return;
      case 'drop':
        if (key !== undefined) dropResponse(key);
        return;
      case 'refuse':
        refuse(verdict.line, key);
        return;
      case 'cut':
        if (key !== undefined) cutResponse(key, verdict.instead);
        return;
      case 'end':
      case 'handoff':
        if (key !== undefined) dropResponse(key);
        closeCall(verdict.line, outcomeHandoff(), 'engine', verdict.reason);
        return;
    }
  };

  const refuse = (line: string, key?: string): void => {
    if (key !== undefined) dropResponse(key);
    sayLine(line);
    history.push({ role: 'model', text: line });
    // Live's context holds a reply the caller did not hear: it is told what was said instead (L2).
    sendLive((wire) => wire.said(line));
    refusals += 1;
    if (restartedForRefusals) {
      // The one restart was used: the refusal line offers a message, and the call ends with one.
      governor.end('guard');
      closeCall(undefined, { v: 1, kind: 'message' }, 'engine', 'refused_after_restart');
      return;
    }
    if (refusals >= 2) requestRestart('refusals');
  };

  /**
   * The screening holds back the rest of the reply (a question it may not ask again): cut as a refusal
   * cuts, so the turn ends. What the caller heard of it is kept and reported. `instead` is said when they
   * heard next to nothing, so nobody is left in silence (PANT-4274).
   * Live goes on generating the reply; the rest of it is dropped as it comes.
   */
  const cutResponse = (key: string, instead?: string): void => {
    const gate = gates.get(key);
    const heard = gate === undefined ? '' : heardOf(gate);
    governor.observe({ type: 'interrupted', responseId: key, heardText: heard });
    if (heard !== '') history.push({ role: 'model', text: heard });
    dropResponse(key);
    if (instead !== undefined && !ended && (heard.match(/\p{L}+/gu)?.length ?? 0) < HEARD_ENOUGH_WORDS) {
      sayFixed(instead);
      governor.observe({ type: 'said', line: instead });
    }
    noticeDue = true;
  };

  /** What the caller heard of a response: its released audio, or in `text_out` the lines the TTS voice began. */
  const heardOf = (gate: ResponseGate): string => {
    if (!textOut) return gate.heard();
    let spoken = gate.text.slice(0, spokenOf.get(gate) ?? 0).trim();
    const unheard = queue.filter(
      (item): item is Extract<Item, { kind: 'line' }> =>
        item.kind === 'line' && item.responseId === gate.responseId && item.released === 0,
    );
    for (const item of unheard.reverse())
      if (spoken.endsWith(item.text)) spoken = spoken.slice(0, -item.text.length).trim();
    return spoken;
  };

  // ---- Live's events -------------------------------------------------------------------------

  const partyTurn = (parts: Turn['parts']): Turn =>
    Object.freeze({
      sessionId: governor.sessionId,
      contact: opts.contact,
      modality: 'text',
      parts: Object.freeze(parts),
    });

  /** The caller's words Live heard become one turn, before the reply they get. */
  const commitHeard = (): boolean => {
    const heard = heardPending;
    heardPending = undefined;
    const text = heard?.text.trim() ?? '';
    if (text === '') return true;
    history.push({ role: 'user', text });
    const verdict = governor.observe({
      type: 'heard',
      turn: partyTurn([Object.freeze({ type: 'text', text, origin: 'party' })]),
    });
    if (verdict.verdict === 'allow') return true;
    carryOut(verdict);
    return false;
  };

  /** The gate of a response, made when its first piece arrives; `undefined` when it is dropped. */
  const responseFor = (key: string): ResponseGate | undefined => {
    if (dropped.has(key) || ended) return undefined;
    let gate = gates.get(key);
    if (gate) return gate;
    if (open !== undefined && open.key !== key) {
      starting = true;
      try {
        finishResponse(open.key);
      } finally {
        starting = false;
      }
    }
    if (ended) return undefined;
    gate = new ResponseGate(key, opts.gate, bytesPerMs);
    gates.set(key, gate);
    open = { key, quietSince: clock.now() };
    if (!textOut) queue.push({ kind: 'live', gate });
    // A refused caller turn gets no answer from Live.
    if (!commitHeard()) {
      dropResponse(key);
      return undefined;
    }
    return dropped.has(key) ? undefined : gate;
  };

  /** In `text_out` mode, speaks the guarded text up to its last sentence end, once. */
  const spokenOf = new WeakMap<ResponseGate, number>();
  const speakGuarded = (gate: ResponseGate, all: boolean): void => {
    const from = spokenOf.get(gate) ?? 0;
    const guarded = gate.text.slice(0, all ? gate.text.length : gate.guardedChars);
    let to = guarded.length;
    if (!all) {
      const ends = [...guarded.matchAll(/[.!?](?:\s|$)/g)];
      const last = ends.at(-1);
      to = last === undefined ? from : (last.index ?? 0) + 1;
    }
    if (to <= from) return;
    spokenOf.set(gate, to);
    sayLine(gate.text.slice(from, to), gate.responseId);
  };

  const onPiece = (responseId: string, text: string): void => {
    const gate = responseFor(responseKey(responseId, true));
    if (!gate) return;
    gate.text += text;
    if (open?.key === gate.responseId) open.quietSince = clock.now();
    const verdict = governor.observe({ type: 'reply_delta', responseId: gate.responseId, text });
    if (verdict.verdict === 'allow') {
      // PCM chunks have no word timestamps. In strict meetings only a whole
      // approved transcript authorizes the corresponding audio.
      if (verdict.guardedChars !== undefined && !(pcm && opts.gate === 'strict')) gate.guard(verdict.guardedChars);
      if (textOut) speakGuarded(gate, false);
      pump();
      return;
    }
    carryOut(verdict, gate.responseId);
  };

  /** The reply is finished: the governor reads it whole, and the gate opens or the reply is cut. */
  const finishResponse = (key: string): void => {
    over.add(key);
    noticeDue = true;
    if (open?.key === key) open = undefined;
    const gate = gates.get(key);
    if (!gate || dropped.has(key)) {
      afterBoundary();
      return;
    }
    gate.complete = true;
    const verdict = governor.observe({ type: 'reply_done', responseId: key });
    if (verdict.verdict === 'allow') {
      gate.open();
      if (gate.text.trim() !== '') history.push({ role: 'model', text: gate.text.trim() });
      if (textOut) speakGuarded(gate, true);
      // Strict: audio no transcript ever covered is not let out (L7).
      if (!textOut && opts.gate === 'strict' && gate.text.trim() === '') dropResponse(key);
      pump();
    } else carryOut(verdict, key);
    afterBoundary();
  };

  /** A turn boundary: a restart or a close that waited for it happens now. */
  const afterBoundary = (): void => {
    if (ended || open !== undefined) return;
    if (closingWords !== undefined) {
      closingWords = undefined;
      closeCall(undefined, outcomeHandoff(), 'engine', decidedReason(), true);
      return;
    }
    if (pendingRestart !== undefined) restartNow();
    else if (noticeDue && !starting) sendNotice();
  };

  const decidedReason = (): string => {
    const outcome = governor.outcome();
    return outcome ? `${outcome.cause}:${outcome.action.type}` : 'engine_ended';
  };

  const onInterrupted = (): void => {
    // The caller spoke over the reply: what they heard is the released part of the one playing.
    const head = queue.find((item) => item.kind === 'live') as { kind: 'live'; gate: ResponseGate } | undefined;
    const gate = head?.gate ?? (open ? gates.get(open.key) : undefined);
    if (gate !== undefined && !dropped.has(gate.responseId)) {
      const heard = gate.heard();
      governor.observe({ type: 'interrupted', responseId: gate.responseId, heardText: heard });
      if (heard !== '') history.push({ role: 'model', text: heard });
      conversation.noteInterrupted?.(heard);
      emit({ type: 'barge_in', heardText: heard });
      dropped.add(gate.responseId);
      over.add(gate.responseId);
      gates.delete(gate.responseId);
      if (open?.key === gate.responseId) open = undefined;
    } else emit({ type: 'barge_in' });
    // Nothing queued is wanted any more; the phone stops at once.
    const playing = queue.length > 0;
    queue.length = 0;
    if (pcm || playing || playheadAt > clock.now()) clearPhone();
    afterBoundary();
  };

  const onFunctionCall = (callId: string, name: string, args: string): void => {
    const link = live;
    if (!commitHeard()) return;
    void governor
      .call({ name, arguments: args })
      .then((result) => afterCall(link, callId, name, result))
      .catch((error: unknown) => {
        log.warn({ err: (error as Error)?.message }, 'a function call failed');
      });
  };

  const afterCall = async (
    link: LiveLink | undefined,
    callId: string,
    name: string,
    result: RealtimeFunctionResult,
  ): Promise<void> => {
    if (ended) return;
    if (result.ended && result.verdict !== undefined) {
      // A guard, monitor or limit closed the conversation: cut and close.
      carryOut(result.verdict, open?.key);
      return;
    }
    if (result.line !== undefined) {
      sayLine(result.line);
      history.push({ role: 'model', text: result.line });
    }
    // An answer noted or a question asked changes where the screening stands.
    noticeDue = true;
    if (live === link && link?.wire !== undefined) {
      const payload = {
        code: result.code,
        ...(result.data === undefined
          ? {}
          : { entries: result.data.map((part) => (part.type === 'text' ? part.text : '')).filter(Boolean) }),
        ...(result.line === undefined ? {} : { said: result.line }),
        ...(result.note === undefined ? {} : { note: result.note }),
      };
      const frame = await link.wire.functionResult(callId, name, payload);
      if (live === link) sendLive(() => frame);
    }
    if (result.ended) {
      // A decision closed it: with a line, the line is the goodbye; without one, Live may still say its own.
      if (result.line !== undefined) closeCall(undefined, outcomeHandoff(), 'engine', decidedReason(), true);
      else {
        closingWords = clock.now() + CLOSING_WORDS_MS;
        afterBoundary();
      }
    }
  };

  const onLive = (event: LiveEvent): void => {
    switch (event.type) {
      case 'ready':
        onReady();
        return;
      case 'heard':
        if (heardPending !== undefined && heardPending.itemId !== event.itemId) commitHeard();
        heardPending = { itemId: event.itemId, text: event.text };
        governor.observe({ type: 'activity' });
        return;
      case 'audio': {
        if (textOut) return; // Text mode speaks through TTS only.
        const gate = responseFor(responseKey(event.responseId, false));
        if (!gate) return;
        const audio = Buffer.from(event.data, 'base64');
        if (!pcm || audio.length % 2 === 0) gate.push(pcm ? audio : pcm24kToMulaw8k(audio));
        pump();
        return;
      }
      case 'transcript':
        if (!textOut) onPiece(event.responseId, event.text);
        return;
      case 'text':
        if (textOut) onPiece(event.responseId, event.text);
        return;
      case 'turn_complete': {
        const key = responseKey(event.responseId, false);
        if (open?.key === key) {
          open.completeAt = clock.now();
          const gate = gates.get(key);
          if (gate) gate.complete = true;
          if (textOut) finishResponse(key);
        } else {
          over.add(key);
          afterBoundary();
        }
        return;
      }
      case 'interrupted':
        onInterrupted();
        return;
      case 'speech_started':
        // A fixed line (the opening, a refusal) is never cut by a sound: only the model's own speech is.
        if (open !== undefined || livePlayheadAt > clock.now() || queue.some((item) => item.kind === 'live'))
          onInterrupted();
        return;
      case 'function_call':
        onFunctionCall(event.callId, event.name, event.arguments);
        return;
      case 'function_cancelled':
        return;
      case 'usage': {
        const verdict = governor.observe({ type: 'usage', usage: event.usage });
        if (verdict.verdict !== 'allow') carryOut(verdict, open?.key);
        return;
      }
      case 'go_away':
        requestRestart('go_away');
        return;
    }
  };

  // ---- Ending --------------------------------------------------------------------------------

  /**
   * Ends the call once: cuts what may not be heard, speaks `line`, hands off, closes the phone after
   * the line. A decision (`keepPassed`) lets Live's guarded closing words play out; a guard, monitor,
   * limit or kill cuts every byte of Live at once.
   */
  const closeCall = (
    line: string | undefined,
    handoff: HandoffData,
    by: RelayEnd['by'],
    reasonCode: string,
    keepPassed = false,
  ): void => {
    if (ended) return;
    ended = true;
    closeLive();
    listener?.close();
    listener = undefined;
    let cut = false;
    for (let i = queue.length - 1; i >= 0; i--) {
      const item = queue[i] as Item;
      if (item.kind === 'live' && !(keepPassed && item.gate.opened)) {
        if (item.gate.released > 0) cut = true;
        queue.splice(i, 1);
      }
    }
    if (cut || (!keepPassed && playheadAt > clock.now())) clearPhone();
    const now = clock.now();
    closing = { closeAt: now, capAt: now + CLOSE_CAP_MS };
    if (line !== undefined) sayLine(line);
    pump();
    emit({ type: 'ended', by });
    resolveDone({ by, reasonCode, handoff });
  };

  /** While closing: the phone is closed once every line played, or at the cap. */
  const closeWhenPlayed = (): void => {
    if (!closing || !media.isOpen()) return;
    const now = clock.now();
    const waiting = queue.some((item) => item.kind === 'line' && !item.failed);
    if (!waiting) closing.closeAt = Math.max(closing.closeAt, playheadAt + 250);
    if ((!waiting && now >= closing.closeAt) || now >= closing.capAt) {
      speaking.abort();
      media.close(NORMAL_CLOSE);
    }
  };

  // ---- Timers --------------------------------------------------------------------------------

  const pumpTimer = timers.setInterval(() => {
    const now = clock.now();
    if (!ended && open?.completeAt !== undefined) {
      const quiet = now - open.quietSince >= TRANSCRIPT_QUIET_MS && now - open.completeAt >= 0;
      if (quiet || now - open.completeAt >= TRANSCRIPT_GRACE_MS) finishResponse(open.key);
    }
    if (!ended && closingWords !== undefined && now >= closingWords) {
      closingWords = undefined;
      if (open) dropResponse(open.key);
      closeCall(
        conversation.farewell ?? NEVER_SILENT_LINES.farewell,
        outcomeHandoff(),
        'engine',
        decidedReason(),
        true,
      );
    }
    if (!ended && waitLineAt !== undefined && now >= waitLineAt) {
      waitLineAt = undefined;
      sayFixed(waits.next());
    }
    pump();
    closeWhenPlayed();
  }, PUMP_MS);

  const tickTimer = timers.setInterval(() => {
    if (ended) return;
    const verdict = governor.tick();
    if (verdict !== undefined) return carryOut(verdict, open?.key);
    const quiet = governor.quietLine();
    if (quiet !== undefined) sayFixed(quiet);
  }, TICK_MS);

  const stopTimers = (): void => {
    timers.clearInterval(pumpTimer);
    timers.clearInterval(tickTimer);
  };

  // ---- The phone -----------------------------------------------------------------------------

  const onCallerAudio = (bytes: Buffer): void => {
    if (ended) return;
    if (taken) {
      listener?.audio(bytes);
      return;
    }
    if (live?.ready) sendLive((wire) => wire.audio(input(bytes)));
    else if (callerBuffer.length < CALLER_BUFFER_FRAMES) callerBuffer.push(bytes);
  };

  if ('onInput' in media)
    media.onInput(onCallerAudio, onInterrupted, (text, before = []) => {
      if (ended || taken) return;
      // What was said in the room since, which nobody asked it: it only has to know it.
      if (before.length > 0) {
        const line: LiveHistoryLine = { role: 'user', text: before.join('\n') };
        history.push(line);
        sendLive((wire) => wire.history([line]));
      }
      heardPending = { itemId: 'caption', text };
      if (commitHeard()) sendLive((wire) => wire.typed(text));
    });
  else
    media.onMessage((text) => {
      let frame: {
        event?: unknown;
        streamId?: unknown;
        media?: { track?: unknown; payload?: unknown };
        dtmf?: { digit?: unknown };
      };
      try {
        frame = JSON.parse(text);
      } catch {
        media.close(POLICY_CLOSE);
        return;
      }
      if (frame.streamId !== opts.streamId) {
        media.close(POLICY_CLOSE);
        return;
      }
      if (frame.event === 'stop') {
        media.close(NORMAL_CLOSE);
        return;
      }
      if (ended) return;
      if (frame.event === 'media' && frame.media?.track === 'inbound' && typeof frame.media.payload === 'string') {
        const audio = Buffer.from(frame.media.payload, 'base64');
        if (audio.length === 0 || audio.length > 8000) {
          media.close(POLICY_CLOSE);
          return;
        }
        onCallerAudio(audio);
      } else if (
        frame.event === 'dtmf' &&
        typeof frame.dtmf?.digit === 'string' &&
        /^[0-9*#A-D]$/.test(frame.dtmf.digit)
      ) {
        const verdict = governor.observe({
          type: 'heard',
          turn: { ...partyTurn([{ type: 'dtmf', digits: frame.dtmf.digit, origin: 'party' }]), modality: 'dtmf' },
        });
        if (verdict.verdict !== 'allow') carryOut(verdict);
      }
    });

  media.onClose(() => {
    stopTimers();
    speaking.abort();
    if (ended) return;
    ended = true;
    closeLive();
    listener?.close();
    listener = undefined;
    emit({ type: 'ended', by: 'caller' });
    resolveDone({ by: 'caller', reasonCode: 'caller_hung_up' });
  });

  // The engine ended the conversation outside any answer here (an operator's end, the host): close too.
  // A decision comes only from a function call here, whose answer closes the call itself, after Live's
  // closing words.
  governor.signal.addEventListener(
    'abort',
    () => {
      queueMicrotask(() => {
        if (ended || governor.outcome()?.cause === 'decision') return;
        closeCall(
          wordsToCloseWith(governor.outcome(), conversation.farewell)[0],
          outcomeHandoff(),
          'engine',
          decidedReason(),
        );
      });
    },
    { once: true },
  );

  // ---- Start ---------------------------------------------------------------------------------

  // The opening line is spoken in the TTS voice, and Live starts knowing it was said.
  const opening = conversation.openingLine?.trim();
  // Linked again in a meeting that went on without it (PANT-4524): Live begins with all that was said so far.
  const before = pcm ? governor.state().history : [];
  const goesOn = before.some((line) => line.role === 'party');
  if (goesOn) {
    if (opening && before[0]?.text !== opening) history.push({ role: 'model', text: opening });
    for (const { role, text } of before) history.push({ role: role === 'party' ? 'user' : 'model', text });
  }
  openLive(goesOn, false);
  if (goesOn) {
    // Said in the room long ago.
  } else if (opening && pcm) {
    // The meeting host already played the disclosure before enabling capture.
    history.push({ role: 'model', text: opening });
    sendLive((wire) => wire.said(opening));
  } else if (opening) sayFixed(opening);

  const mustBeLive = (): void => {
    if (ended || !media.isOpen()) throw new Error('the Live call has ended');
  };

  return {
    sessionId,
    done,
    terminate(reasonCode, terminateOpts) {
      terminated ??= (async () => {
        closeCall(terminateOpts?.speak, { v: 1, kind: 'end' }, 'engine', reasonCode);
      })();
      return terminated;
    },
    speak(text) {
      mustBeLive();
      sayFixed(text);
    },
    handOff(targetId, handOffOpts) {
      mustBeLive();
      const handoff = HandoffDataSchema.parse({ v: 1, kind: 'forward', targetId });
      closeCall(handOffOpts?.speak, handoff, 'engine', OPERATOR_FORWARD);
    },
    take() {
      mustBeLive();
      if (taken) return;
      // Whatever Live was saying stops; Live itself is closed and hears nothing more.
      if (open) dropResponse(open.key);
      const playingLive = queue.some((item) => item.kind === 'live');
      for (let i = queue.length - 1; i >= 0; i--) if ((queue[i] as Item).kind === 'live') queue.splice(i, 1);
      if (playingLive) clearPhone();
      closeLive();
      taken = true;
      callerBuffer.length = 0;
      listener = opts.listen?.(
        (text, last) => {
          if (!last || !taken || ended || text.trim() === '') return;
          heardDuringTakeover(text.trim());
        },
        () => {
          listener = undefined;
        },
      );
    },
    release() {
      if (!taken || ended) return;
      taken = false;
      listener?.close();
      listener = undefined;
      pendingRestart = undefined;
      openLive(true, false);
    },
    restart() {
      requestRestart('settings');
    },
  };

  /** What the caller says while an operator holds the call: kept, and given to the held handler (no model). */
  function heardDuringTakeover(text: string): void {
    history.push({ role: 'user', text });
    const turn = partyTurn([Object.freeze({ type: 'text', text, origin: 'party' })]);
    void (async () => {
      try {
        for await (const _event of conversation.handler(turn, conversation.signal)) {
          // An operator answers; nothing the engine yields here is spoken.
        }
      } catch (error) {
        log.warn({ err: (error as Error)?.message }, 'a held turn failed');
      }
    })();
  }
}
