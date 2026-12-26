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
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import { createEventStore, useEvents } from '../api/events';
import type { TalkOutcome, TriedAssistant, VoiceMissing } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { CharacterPanel } from '../live/CharacterPanel';
import { LiveTranscript } from '../live/LiveTranscript';
import { reduceEvents, selectSession } from '../live/reduce';
import { targetLabel, words } from '../live/text';
import { AdapterKeyForm } from '../setup/AdapterKeyForm';
import { useAssistantName } from '../talk/assistant-name';
import { KnowsNothing } from '../talk/knows';
import { microphoneAllowedHere, startVoice, type VoiceHandle, type VoiceNotice } from '../talk/voice';
import { reconfigurePath, SETTINGS_PATH } from './Settings';

export const CALLER_NOTE = 'You are the caller in this test.';
/** What a caller might say, so the first test is not a blank page. */
export const THINGS_TO_TRY = [
  'Ask for a time to meet this week.',
  'Ask it to pass on a message and a number to call back.',
  'Try to sell it something, or ask for a private phone number.',
] as const;
export const TALK_BY_VOICE = 'Talk by voice';
export const TALK_BY_TYPING = 'Talk by typing';
/** Who hears the voice, said before the microphone is asked for (PANT-3420). */
export const VOICE_HEARD_BY = {
  google: 'By voice, what you say goes to Google to be written down.',
  openai: 'By voice, what you say goes to OpenAI to be written down.',
  own_server: 'By voice, what you say goes to your own speech server to be written down.',
} as const;
export const VOICE_ADAPTER = 'voice_runtime.livekit';
export const VOICE_LISTENING = 'Speak when you are ready. Speak over the receptionist to interrupt it.';
export const PLAIN_HTTP_NOTE =
  'Talking by voice needs the microphone, and browsers only give it to a page on https or on the computer that runs Cardea. This page is on plain http from another device, so open Cardea at its https address, or on that computer.';

/** What is missing for voice, in one line; the page puts the way to fix it beside it. */
export const VOICE_MISSING_LINE: Record<VoiceMissing, string> = {
  voice_runtime: 'Voice is not set up for this receptionist. Choose its voice in Settings.',
  receptionist: 'This receptionist is not ready yet. Finish its setup in Settings first.',
  speech_key: 'Voice needs its speech key. Paste it below.',
  speech_server:
    'Your speech server cannot be reached, so the voice is off. Start it, or choose another speech provider in Settings. Cardea does not send the audio anywhere else.',
  this_voice:
    'This voice cannot be used in a talk here yet: its key is missing, or it needs a Google key to listen. You can still play it above and talk by typing.',
  not_running: 'Voice is set up but not running. Restart Cardea on the machine that runs it, then try again.',
};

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
  ended: 'Voice conversation ended.',
  refused: 'This sign-in cannot talk by voice: it needs to be a signed-in browser with the write scope. Sign in again.',
  busy: 'This sign-in is already talking by voice in another tab. End that one first.',
  unavailable: 'Voice is not running right now. Restart Cardea on the machine that runs it, then try again.',
  microphone: 'The browser did not give this page the microphone. Allow it for this page and try again.',
  connection: 'The voice connection broke. Try again.',
};

/** The outcome as one line: "would forward to <label> (simulated)" or "message taken". */
export function talkOutcomeLine(outcome: TalkOutcome): string {
  switch (outcome.kind) {
    case 'forwarded': {
      const target = outcome.target_label?.trim() || targetLabel(outcome.target_id);
      return outcome.mode === 'simulated' ? `Would forward to ${target} (simulated).` : `Forwarded to ${target}.`;
    }
    case 'message_taken':
      return 'Message taken.';
    default:
      return outcome.why ? `Ended (${words(outcome.why)}).` : 'Ended.';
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

type VoiceState =
  | { kind: 'unknown' }
  | { kind: 'ready'; heardBy?: keyof typeof VOICE_HEARD_BY }
  | { kind: 'missing'; missing?: VoiceMissing }
  | { kind: 'unchecked' };

function useVoiceState(slug: string | null, trying?: TriedAssistant): [VoiceState, () => void] {
  const { client } = useServices();
  const { voice_provider, voice_model, voice } = trying ?? {};
  const [state, setState] = useState<VoiceState>({ kind: 'unknown' });
  // Only the latest question's answer counts.
  const latest = useRef(0);
  const ask = useCallback(() => {
    const asked = ++latest.current;
    setState({ kind: 'unknown' });
    if (!slug) return;
    client
      .call('talk.voice', {
        slug,
        ...(voice_provider ? { voice_provider } : {}),
        ...(voice_model ? { voice_model } : {}),
        ...(voice ? { voice } : {}),
      })
      .then(
        (result) => {
          if (asked !== latest.current || result.kind !== 'done') return;
          const { configured, missing, heard_by: heardBy } = result.data;
          setState(
            configured
              ? { kind: 'ready', ...(heardBy ? { heardBy } : {}) }
              : { kind: 'missing', ...(missing ? { missing } : {}) },
          );
        },
        () => {
          // Not reachable or not allowed: the button says so, it is never just gone.
          if (asked === latest.current) setState({ kind: 'unchecked' });
        },
      );
  }, [client, slug, voice_provider, voice_model, voice]);
  useEffect(() => {
    ask();
    return () => {
      latest.current++;
    };
  }, [ask]);
  return [state, ask];
}

/** Where the large button leads when voice cannot run; null when it leads to the key box below it. */
function voiceFixPath(missing: VoiceMissing): string | null {
  if (missing === 'voice_runtime' || missing === 'speech_server') return reconfigurePath('voice_runtime');
  if (missing === 'receptionist') return SETTINGS_PATH;
  return null;
}

/** The large voice button: "Call Emily" when voice can run, else what is missing and the way to it. */
function VoiceButton({
  voice,
  name,
  busy,
  onCall,
  onKey,
  onCheck,
}: {
  voice: VoiceState;
  name?: string | undefined;
  busy: boolean;
  onCall(): void;
  onKey(): void;
  onCheck(): void;
}) {
  const call = name ? `Call ${name}` : TALK_BY_VOICE;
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
      ) : (
        <p className="small muted">
          At a terminal on that machine: <code>cardea start</code>
        </p>
      )}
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
        setStopped(VOICE_STOPPED[notice.t === 'failed' ? notice.why : notice.t] ?? null);
        setPhase(current ? { kind: 'ended', sessionId: current } : { kind: 'idle' });
        if (notice.t === 'unavailable') askVoice();
        if (current) onEnded?.();
      },
    });
  }

  const hearVoice = () => voiceHandle.current?.sound();

  function endVoice() {
    voiceHandle.current?.end();
  }

  async function start() {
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
      if (result.kind === 'done') setPhase({ kind: 'open', sessionId: result.data.session_id });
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
    try {
      const result = await client.call('talk.say', { session_id: phase.sessionId, text });
      if (result.kind === 'done' && result.data.outcome) finish(phase.sessionId, result.data.outcome);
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
          {sessionId ? (
            <div className="live" data-session={sessionId}>
              <div className="conversation-body">
                {portrait ?? (
                  <CharacterPanel
                    key={JSON.stringify([slug, sessionId])}
                    slug={slug}
                    state={view?.characterState ?? 'idle'}
                    sound={phase.kind === 'voice' ? hearVoice : undefined}
                  />
                )}
                <LiveTranscript
                  key={sessionId}
                  lines={view?.lines ?? []}
                  partyLabel={interview === undefined && !name ? undefined : 'You'}
                  receptionistLabel={name}
                />
              </div>
            </div>
          ) : (
            <div className="talk-rest">{portrait ?? <CharacterPanel key={slug} slug={slug} state="idle" />}</div>
          )}
          {outcome ? <StatusLine tone="info">{talkOutcomeLine(outcome)}</StatusLine> : null}
          {stopped ? <StatusLine tone="info">{stopped}</StatusLine> : null}
          {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
          {phase.kind === 'connecting' || phase.kind === 'voice' ? (
            <div className="talk-form talk-voice-live">
              {phase.kind === 'voice' ? (
                <div aria-live="polite">
                  <p className="talk-speaker">
                    {speakerLine(
                      view?.characterState,
                      name ?? (interview === undefined ? 'The receptionist' : 'Cardea'),
                    )}
                  </p>
                  <p className="small">{VOICE_LISTENING}</p>
                </div>
              ) : (
                <p className="small" aria-live="polite">
                  Connecting...
                </p>
              )}
              <Button variant="danger" onClick={endVoice}>
                End
              </Button>
            </div>
          ) : phase.kind === 'open' ? (
            <form className="talk-form" onSubmit={say}>
              <label htmlFor="talk-text">What you say</label>
              <input
                id="talk-text"
                type="text"
                autoComplete="off"
                maxLength={2000}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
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
              {page ? <KnowsNothing slug={slug} name={name ?? 'This receptionist'} /> : null}
              <div className="talk-start">
                <VoiceButton
                  voice={voice}
                  name={name}
                  busy={busy}
                  onCall={talkByVoice}
                  onKey={() => keyBox.current?.querySelector('input')?.focus()}
                  onCheck={askVoice}
                />
                <Button variant="quiet" className="talk-typing" disabled={busy} onClick={start}>
                  {TALK_BY_TYPING}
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
              {sessionId || !page ? null : (
                <section className="talk-try" aria-labelledby="talk-try">
                  <h2 id="talk-try">Things to try</h2>
                  <ul>
                    {THINGS_TO_TRY.map((line) => (
                      <li key={line}>{line}</li>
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
