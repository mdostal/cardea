// The talk page: the operator plays the caller in a typed test conversation with the selected
// receptionist. "Talk by typing" calls `talk.start`, each line typed calls `talk.say`, "End" calls `talk.end`;
// the conversation runs on the local channel of the same host as every other channel, so what the
// receptionist does here is what it does on a call. A forward is simulated.
//
// The transcript is drawn only from the event stream, narrowed to this session and reduced like the
// live panel; the replies `talk.say` returns sit in the envelope's `untrusted` part and are not used
// here. The outcome line is built from trusted codes and the configured target's label.
//
// "Talk by voice" (PANT-3415, D110) starts a voice conversation in the same tab: the microphone goes to
// the receptionist's own voice runtime through the operator listener, and the transcript and character
// come from the same event stream. The session is the signed-in browser's, its token goes in the voice
// socket's first message, and the page never shows a voice link or anything that holds a token. When
// voice is not set up the page says what is missing and leads to the setting or the key box.
//
// Voice is the one main way (PANT-3518): the large button is always the voice one. With a name it reads
// "Call Emily"; when voice cannot run it says what is missing and leads to it, and typing is a small link
// beside it. Text never stands in for voice without a word. While a voice conversation runs, one line says
// who is speaking.
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import { createEventStore, useEvents } from '../api/events';
import type { TalkOutcome, TriedAssistant, VoiceMissing } from '../api/operations';
import { useTalking } from '../app/holding';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { DictationButton, withWords } from '../components/DictationButton';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { CharacterPanel } from '../live/CharacterPanel';
import { LiveTranscript } from '../live/LiveTranscript';
import { reduceEvents, selectSession } from '../live/reduce';
import { targetLabel } from '../live/text';
import { AdapterKeyForm } from '../setup/AdapterKeyForm';
import { useAssistantName } from '../talk/assistant-name';
import { KnowsNothing } from '../talk/knows';
import { Listening, Working } from '../talk/Listening';
import { microphoneAllowedHere, startVoice, type VoiceHandle, type VoiceNotice } from '../talk/voice';
import {
  PLAIN_HTTP_NOTE,
  useVoiceState,
  VOICE_HEARD_BY,
  VOICE_MISSING_LINE,
  type VoiceState,
} from '../talk/voice-state';
import { reconfigurePath, SETTINGS_PATH } from './Settings';
import { RulesOffer, wantsRules } from './YourRules';

export const CALLER_NOTE = 'You are the caller in this test.';
/** What a caller might say, so the first test is not a blank page. */
export const THINGS_TO_TRY = [
  'Could we meet this week?',
  'Could you take a message for me?',
  'Can I have your private phone number?',
] as const;
export const TALK_BY_VOICE = 'Talk by voice';
export const TALK_BY_TYPING = 'Talk by typing';
export { PLAIN_HTTP_NOTE, VOICE_HEARD_BY, VOICE_MISSING_LINE };
export const VOICE_ADAPTER = 'voice_runtime.livekit';
export const VOICE_LISTENING = 'Speak when you are ready. Speak over the receptionist to interrupt it.';
/** What the large voice button says when voice cannot run: what is missing, and where it leads. */
export function voiceFixLabel(missing: VoiceMissing, name?: string): string {
  const to = name ? ` to call ${name}` : '';
  switch (missing) {
    case 'voice_runtime':
      return `Set up voice${to}`;
    case 'speech_server':
      return `Choose a speech provider${to}`;
    case 'receptionist':
      return `Finish the setup${to}`;
    case 'speech_key':
      return `Paste the speech key${to}`;
    case 'this_voice':
      return 'Not in this voice yet';
    default:
      return `Restart Cardea${to}`;
  }
}
export const VOICE_CHECKING = 'Checking voice...';
export const VOICE_OFF = 'Voice is off';
export const VOICE_OFF_LINE = 'Voice cannot run for this receptionist right now, and the server did not say why.';
export const VOICE_UNCHECKED = 'Voice could not be checked';
export const VOICE_UNCHECKED_LINE = 'Cardea did not answer whether voice can run. Check again.';

const SPEAKS = new Set(['speaking', 'pleased', 'sorry', 'goodbye']);
/** How often it is looked at whether the assistant is still heard, and how many quiet looks mean it is done. */
const LOOK_MS = 150;
const QUIET_LOOKS = 4;

/** Who is speaking in a voice conversation, from the character's state: a fixed sentence and the name. */
export function speakerLine(state: string | undefined, name: string): string {
  switch (state) {
    case 'speaking':
    case 'pleased':
    case 'sorry':
    case 'goodbye':
      return `${name} is speaking.`;
    case 'thinking':
    case 'confused':
      return `${name} is thinking.`;
    default:
      return `${name} is listening. Your turn.`;
  }
}

/** What a voice conversation that stopped says, when it stopped for a reason. */
export const VOICE_STOPPED: Partial<Record<VoiceNotice['t'] | 'microphone' | 'connection', string>> = {
  ended: 'You ended the conversation.',
  refused: 'This sign-in cannot talk by voice: it needs to be a signed-in browser with the write scope. Sign in again.',
  busy: 'This sign-in is already talking by voice in another tab. End that one first.',
  unavailable: 'Voice is not running right now. Restart Cardea on the machine that runs it, then try again.',
  microphone: 'The browser did not give this page the microphone. Allow it for this page and try again.',
  connection: 'The voice connection broke. Try again.',
};

function ending(kind: string, why?: string): string {
  if (why === 'caller_hung_up' || why === 'operator_ended' || why === 'caller_request')
    return 'You ended the conversation.';
  if (why === 'no_fit') return 'The receptionist ended the conversation because the request was outside its scope.';
  if (why === 'limit_silence') return 'The receptionist ended the conversation after a long silence.';
  if (why?.startsWith('limit_')) return 'Cardea ended the conversation because it reached a call limit.';
  if (why === 'loop_detected') return 'The receptionist ended the conversation because it was repeating itself.';
  if (kind === 'forwarded') return 'The receptionist ended the test to simulate transferring the call.';
  if (kind === 'message_taken') return 'The receptionist ended the conversation after taking a message.';
  if (why === 'completed') return 'The receptionist ended the conversation because the request was complete.';
  return 'The receptionist ended the conversation. No further reason was reported.';
}

export function talkOutcomeLine(outcome: TalkOutcome): string {
  switch (outcome.kind) {
    case 'forwarded': {
      const target = outcome.target_label?.trim() || targetLabel(outcome.target_id);
      return outcome.mode === 'simulated' ? `Would forward to ${target} (simulated).` : `Forwarded to ${target}.`;
    }
    case 'message_taken':
      return `Message taken. ${ending(outcome.kind, outcome.why)}`;
    default:
      return ending(outcome.kind, outcome.why);
  }
}

function failure(error: unknown): string {
  if (error instanceof OperationError) {
    if (error.code === 'forbidden') return 'This token cannot run test conversations; it needs the write scope.';
    if (error.code === 'invalid_input') return error.message;
  }
  return 'The receptionist could not be reached. Try again.';
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'open'; sessionId: string }
  | { kind: 'connecting' }
  | { kind: 'voice'; sessionId: string }
  | { kind: 'ended'; sessionId: string | null };

/** Where the large button leads when voice cannot run; null when it leads to the key box below it. */
function voiceFixPath(missing: VoiceMissing): string | null {
  if (missing === 'voice_runtime' || missing === 'speech_server') return reconfigurePath('voice_runtime');
  if (missing === 'receptionist') return SETTINGS_PATH;
  return null;
}

/** The large voice button: "Call Emily" when voice can run, else what is missing and the way to it. */
function VoiceButton({
  slug,
  voice,
  name,
  busy,
  again,
  onCall,
  onKey,
  onCheck,
}: {
  slug: string;
  voice: VoiceState;
  name?: string | undefined;
  busy: boolean;
  /** A voice conversation just ended on this page, so the button offers the same mode again. */
  again: boolean;
  onCall(): void;
  onKey(): void;
  onCheck(): void;
}) {
  const call = again ? 'Talk again' : name ? `Call ${name}` : TALK_BY_VOICE;
  if (voice.kind === 'ready') {
    return (
      <Button className="btn-call" disabled={busy || !microphoneAllowedHere()} onClick={onCall}>
        {call}
      </Button>
    );
  }
  if (voice.kind === 'missing' && voice.missing) {
    const label = voiceFixLabel(voice.missing, name);
    const path = voiceFixPath(voice.missing);
    if (path) {
      return (
        <Link href={path} className="btn btn-primary btn-call">
          {label}
        </Link>
      );
    }
    if (voice.missing === 'not_running') return <RestartForVoice slug={slug} label={label} onBack={onCheck} />;
    return (
      <Button className="btn-call" disabled={voice.missing !== 'speech_key'} onClick={onKey}>
        {label}
      </Button>
    );
  }
  if (voice.kind === 'unchecked') {
    return (
      <Button className="btn-call" onClick={onCheck}>
        {VOICE_UNCHECKED}
      </Button>
    );
  }
  return (
    <Button className="btn-call" disabled>
      {voice.kind === 'missing' ? VOICE_OFF : VOICE_CHECKING}
    </Button>
  );
}

/** How often, and how long, the page asks whether voice is back after the restart. */
const BACK_EVERY_MS = 2_000;
const BACK_WITHIN_MS = 60_000;

/** Voice is set up but not running: Cardea restarts itself where it can, else the page says how to do it by hand. */
function RestartForVoice({ slug, label, onBack }: { slug: string; label: string; onBack(): void }) {
  const { client, person } = useServices();
  const [state, setState] = useState<'open' | 'busy' | 'by_hand'>('open');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const restart = async () => {
    setState('busy');
    if (!(await person.restart(slug).catch(() => false))) {
      setState('by_hand');
      return;
    }
    const until = Date.now() + BACK_WITHIN_MS;
    while (live.current && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, BACK_EVERY_MS));
      // Not back yet is expected here; the next try asks again.
      const now = await client.call('talk.voice', { slug }).catch(() => undefined);
      if (now?.kind === 'done' && now.data.configured && !now.data.missing) return onBack();
    }
    if (live.current) setState('by_hand');
  };
  if (state === 'by_hand') {
    return (
      <p className="small">
        Cardea could not bring voice back by itself. Close Cardea on the computer it runs on and start it again, then
        load this page again.
      </p>
    );
  }
  return (
    <Button className="btn-call" disabled={state === 'busy'} onClick={() => void restart()}>
      {state === 'busy' ? 'Restarting...' : label}
    </Button>
  );
}

/** What is missing for voice, in words, and the key box or the restart command when that is the fix. */
function VoiceSetup({ slug, missing, onStored }: { slug: string; missing: VoiceMissing; onStored(): void }) {
  return (
    <div className="talk-voice-setup" data-missing={missing}>
      <p className="small">{VOICE_MISSING_LINE[missing]}</p>
      {missing === 'voice_runtime' ||
      missing === 'speech_server' ||
      missing === 'receptionist' ||
      missing === 'this_voice' ? null : missing === 'speech_key' ? (
        <AdapterKeyForm
          receptionist={slug}
          adapter={VOICE_ADAPTER}
          command={`cardea settings wizard ${slug} voice_runtime`}
          onStored={onStored}
        />
      ) : null}
    </div>
  );
}

export function Talk() {
  const { slug } = useSelection();
  const name = useAssistantName(slug);
  // A new receptionist starts a new test.
  return <TalkWith key={slug ?? ''} slug={slug} {...(name ? { name } : {})} />;
}

export interface TalkWithProps {
  slug: string | null;
  /** The setup interview to hold in place of a test call (PANT-3461); the page around it says what it is. */
  interview?: string;
  /** Runs once each conversation is over, however it ended. */
  onEnded?(): void;
  /** Who you call (PANT-3518): the button reads "Call Emily" and the live line says who is speaking. */
  name?: string;
  /** Drawn inside a card of its own: no page title and no list of things to try. */
  embedded?: boolean;
  /** Answers as this assistant, which is not saved (PANT-3532): the voice and the manner of the Customize page. */
  trying?: TriedAssistant;
  /** Drawn in place of the receptionist's own character, for one that is not saved. */
  portrait?: ReactNode;
}

export function TalkWith({ slug, interview, onEnded, name, embedded = false, trying, portrait }: TalkWithProps) {
  const { client, openStream, session } = useServices();
  const [voice, askVoice] = useVoiceState(slug, trying);
  const voiceHandle = useRef<VoiceHandle | null>(null);
  const endedHere = useRef(false);
  const [stopped, setStopped] = useState<string | null>(null);
  const [store] = useState(createEventStore);
  const events = useEvents(store);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [outcome, setOutcome] = useState<TalkOutcome | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionId = phase.kind === 'idle' || phase.kind === 'connecting' ? null : phase.sessionId;
  const keyBox = useRef<HTMLDivElement | null>(null);
  const page = interview === undefined && !embedded;
  useTalking(phase.kind !== 'idle' && phase.kind !== 'ended');

  // Leaving the page ends a voice conversation: the microphone is never left open.
  useEffect(() => () => voiceHandle.current?.end(), []);

  // The stream for this session only; events for any other session are dropped.
  useEffect(() => {
    store.clear();
    if (!slug || !sessionId) return;
    const handle = openStream({
      slug,
      session: sessionId,
      onEvent: (event) => {
        if (event.sessionId === sessionId) store.add(event);
      },
    });
    return () => handle.close();
  }, [store, slug, sessionId, openStream]);

  const view = useMemo(() => selectSession(reduceEvents(events), sessionId), [events, sessionId]);

  // The call record groups model ends under completed. Its decision carries the specific reason.
  const reason = outcome && outcome.kind !== 'forwarded' ? outcome.why : view?.outcome?.why;
  const endReason =
    (reason === 'completed' || !reason) && view?.decision?.action === 'end' ? (view.decision.reason ?? reason) : reason;

  const finish = (id: string, result: TalkOutcome) => {
    if (interview === undefined) setOutcome(result);
    setPhase({ kind: 'ended', sessionId: id });
    onEnded?.();
  };

  function talkByVoice() {
    const token = session.token();
    if (!slug || !token || voiceHandle.current) return;
    setError(null);
    setOutcome(null);
    setStopped(null);
    setPhase({ kind: 'connecting' });
    endedHere.current = false;
    let current: string | null = null;
    voiceHandle.current = startVoice({
      slug,
      token,
      ...(interview === undefined ? {} : { interview }),
      ...(trying === undefined ? {} : { trying }),
      onNotice(notice) {
        if (notice.t === 'session') {
          current = notice.id;
          setPhase({ kind: 'voice', sessionId: notice.id });
          return;
        }
        voiceHandle.current = null;
        setStopped(
          notice.t === 'ended' && !endedHere.current
            ? notice.reason === 'timeout'
              ? 'Cardea ended the conversation at the time limit.'
              : 'remote'
            : (VOICE_STOPPED[notice.t === 'failed' ? notice.why : notice.t] ?? null),
        );
        setPhase(current ? { kind: 'ended', sessionId: current } : { kind: 'idle' });
        if (notice.t === 'unavailable') askVoice();
        if (current) onEnded?.();
      },
    });
  }

  const hearVoice = () => voiceHandle.current?.sound();
  const hearMe = () => voiceHandle.current?.level();
  // The stream says when a reply begins, not when its last word was heard: after that it is the person's turn.
  const [saidIt, setSaidIt] = useState(false);
  const byVoice = phase.kind === 'voice';
  useEffect(() => {
    if (!byVoice) return;
    let heard = false;
    let quiet = 0;
    const look = setInterval(() => {
      quiet = voiceHandle.current?.talking() ? 0 : quiet + 1;
      if (quiet === 0) {
        heard = true;
        setSaidIt(false);
      } else if (heard && quiet >= QUIET_LOOKS) {
        heard = false;
        setSaidIt(true);
      }
    }, LOOK_MS);
    return () => {
      clearInterval(look);
      setSaidIt(false);
    };
  }, [byVoice]);
  const state = view?.characterState ?? 'idle';
  const speaks = SPEAKS.has(state);
  useEffect(() => {
    if (!speaks) setSaidIt(false);
  }, [speaks]);
  const speaker = saidIt && speaks ? 'idle' : state;

  // Starting and ending take the pressed button away; the focus goes to the one that matters next, never to nothing.
  const endButton = useRef<HTMLButtonElement>(null);
  const sayBox = useRef<HTMLInputElement>(null);
  const startRow = useRef<HTMLDivElement>(null);
  const kind = phase.kind;
  const wasKind = useRef(kind);
  useEffect(() => {
    const was = wasKind.current;
    wasKind.current = kind;
    if (was === kind || document.activeElement !== document.body) return;
    if (kind === 'connecting' || kind === 'voice') endButton.current?.focus();
    else if (kind === 'open') sayBox.current?.focus();
    else startRow.current?.querySelector('button')?.focus();
  }, [kind]);

  function endVoice() {
    endedHere.current = true;
    voiceHandle.current?.end();
  }

  async function start(firstLine?: string) {
    if (!slug) return;
    setBusy(true);
    setError(null);
    setOutcome(null);
    setStopped(null);
    try {
      const result = await client.call('talk.start', {
        slug,
        ...(interview === undefined ? {} : { interview }),
        ...(trying === undefined ? {} : { trying }),
      });
      if (result.kind === 'done') {
        const id = result.data.session_id;
        setPhase({ kind: 'open', sessionId: id });
        if (firstLine) await sendLine(id, firstLine);
      }
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  }

  async function say(event: FormEvent) {
    event.preventDefault();
    if (phase.kind !== 'open') return;
    const text = draft.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    // Emptied now, not when the answer comes: what is typed while waiting stays.
    setDraft('');
    await sendLine(phase.sessionId, text);
  }

  async function sendLine(id: string, text: string) {
    try {
      const result = await client.call('talk.say', { session_id: id, text });
      if (result.kind === 'done' && result.data.outcome) finish(id, result.data.outcome);
    } catch (caught) {
      setDraft((now) => now || text);
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  }

  async function end() {
    if (phase.kind !== 'open') return;
    setBusy(true);
    setError(null);
    try {
      const result = await client.call('talk.end', { session_id: phase.sessionId });
      if (result.kind === 'done') finish(phase.sessionId, result.data.outcome);
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      {...(page
        ? { 'aria-labelledby': 'screen-title' }
        : { 'aria-label': name ? `Talk with ${name}` : 'Conversation' })}
      className="talk-screen"
    >
      {page ? (
        <>
          <h1 id="screen-title">Talk</h1>
          <p className="talk-caller">{CALLER_NOTE}</p>
        </>
      ) : null}
      {!slug ? (
        <EmptyState title="No receptionist">Choose a receptionist to talk to.</EmptyState>
      ) : (
        <>
          {/* One face for rest and for the talk, so it is there when it picks up instead of loading again. */}
          <div className={sessionId ? 'live' : 'talk-rest'} data-session={sessionId ?? undefined}>
            <div className={sessionId ? 'conversation-body' : 'talk-face'}>
              {portrait ?? (
                <CharacterPanel
                  key={slug}
                  slug={slug}
                  state={sessionId ? speaker : 'idle'}
                  resting={!sessionId || phase.kind === 'ended'}
                  sound={phase.kind === 'voice' ? hearVoice : undefined}
                />
              )}
              {sessionId ? (
                <LiveTranscript
                  key={sessionId}
                  lines={view?.lines ?? []}
                  partyLabel={interview === undefined && !name ? undefined : 'You'}
                  receptionistLabel={name}
                  announce={phase.kind !== 'voice'}
                  quiet={!page}
                />
              ) : null}
            </div>
          </div>
          {/* In the setup talk the operator is the party: asking how calls come through leads to Your rules (PANT-3530). */}
          {interview !== undefined &&
          (view?.lines ?? []).some((line) => line.kind === 'party' && wantsRules(line.text.text)) ? (
            <RulesOffer />
          ) : null}
          {outcome ? (
            <StatusLine tone="info">
              {talkOutcomeLine(outcome.kind === 'ended' && endReason ? { ...outcome, why: endReason } : outcome)}
            </StatusLine>
          ) : null}
          {stopped ? (
            <StatusLine tone="info">
              {stopped === 'remote' ? ending(view?.outcome?.outcome ?? 'ended', endReason) : stopped}
            </StatusLine>
          ) : null}
          {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
          {phase.kind === 'connecting' || phase.kind === 'voice' ? (
            <div className="talk-form talk-voice-live">
              <div>
                {/* Who speaks changes with every turn: it is shown, and only the connection is announced. */}
                <p className="talk-speaker" data-state={phase.kind === 'voice' ? speaker : 'connecting'}>
                  <Listening hear={phase.kind === 'voice' && speaker !== 'speaking' ? hearMe : undefined} />
                  <span key={phase.kind}>
                    {phase.kind === 'voice'
                      ? speakerLine(speaker, name ?? (interview === undefined ? 'The receptionist' : 'Cardea'))
                      : 'Connecting...'}
                  </span>
                </p>
                {phase.kind === 'voice' ? <p className="small">{VOICE_LISTENING}</p> : null}
                <p className="visually-hidden" role="status">
                  {phase.kind === 'voice' ? 'Connected. You can speak now.' : 'Connecting'}
                </p>
              </div>
              <Button ref={endButton} variant="danger" onClick={endVoice}>
                End
              </Button>
            </div>
          ) : phase.kind === 'open' ? (
            <form className="talk-form" onSubmit={say}>
              {busy ? <Working>{`${name ?? 'The receptionist'} is thinking...`}</Working> : null}
              <label htmlFor="talk-text">What you say</label>
              <input
                id="talk-text"
                ref={sayBox}
                type="text"
                autoComplete="off"
                maxLength={2000}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
              <DictationButton
                slug={slug}
                onWords={(heard) => setDraft((now) => withWords(now, heard).slice(0, 2000))}
              />
              <Button type="submit" disabled={busy || !draft.trim()}>
                Say
              </Button>
              <Button variant="danger" disabled={busy} onClick={end}>
                End
              </Button>
            </form>
          ) : (
            <>
              <div className="talk-start" ref={startRow}>
                <VoiceButton
                  slug={slug}
                  voice={voice}
                  name={name}
                  busy={busy}
                  again={phase.kind === 'ended' && stopped !== null}
                  onCall={talkByVoice}
                  onKey={() => keyBox.current?.querySelector('input')?.focus()}
                  onCheck={askVoice}
                />
                <Button variant="quiet" className="talk-typing" disabled={busy} onClick={() => void start()}>
                  {phase.kind === 'ended' && !stopped ? 'Talk again' : TALK_BY_TYPING}
                </Button>
              </div>
              {voice.kind === 'ready' && !microphoneAllowedHere() ? (
                <p className="small muted talk-voice">{PLAIN_HTTP_NOTE}</p>
              ) : null}
              {voice.kind === 'ready' && voice.heardBy ? (
                <p className="small muted talk-voice">{VOICE_HEARD_BY[voice.heardBy]}</p>
              ) : null}
              {voice.kind === 'missing' && voice.missing ? (
                <div ref={keyBox}>
                  <VoiceSetup slug={slug} missing={voice.missing} onStored={askVoice} />
                </div>
              ) : null}
              {voice.kind === 'missing' && !voice.missing ? (
                <p className="small muted talk-voice">{VOICE_OFF_LINE}</p>
              ) : null}
              {voice.kind === 'unchecked' ? <p className="small muted talk-voice">{VOICE_UNCHECKED_LINE}</p> : null}
              {page ? <KnowsNothing slug={slug} name={name ?? 'This receptionist'} /> : null}
              {sessionId || !page ? null : (
                <section className="talk-try" aria-labelledby="talk-try">
                  <h2 id="talk-try">Things to try</h2>
                  <ul>
                    {THINGS_TO_TRY.map((line) => (
                      <li key={line}>
                        <Button variant="secondary" disabled={busy} onClick={() => void start(line)}>
                          {line}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
