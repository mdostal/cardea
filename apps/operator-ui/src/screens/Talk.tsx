// The talk page: the operator plays the caller in a typed test conversation with the selected
// receptionist. "Start" calls `talk.start`, each line typed calls `talk.say`, "End" calls `talk.end`;
// the conversation runs on the local channel of the same host as every other channel, so what the
// receptionist does here is what it does on a call. A forward is simulated.
//
// The transcript is drawn only from the event stream, narrowed to this session and reduced like the
// live panel; the replies `talk.say` returns sit in the envelope's `untrusted` part and are not used
// here. The outcome line is built from trusted codes and the configured target's label.
//
// When local voice is configured, a note says where its link is printed; the page itself never shows
// a voice link or anything that holds a token.
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { OperationError } from '../api/client';
import { createEventStore, useEvents } from '../api/events';
import type { TalkOutcome } from '../api/operations';
import { useSelection, useServices } from '../app/services';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { StatusLine } from '../components/StatusLine';
import { CharacterPanel } from '../live/CharacterPanel';
import { LiveTranscript } from '../live/LiveTranscript';
import { reduceEvents, selectSession } from '../live/reduce';
import { targetLabel, words } from '../live/text';

export const CALLER_NOTE = 'You are the caller in this test.';
export const VOICE_NOTE =
  'Local voice is set up. To talk to it by voice, open the voice page from the link `cardea start` prints on this computer.';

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

type Phase = { kind: 'idle' } | { kind: 'open'; sessionId: string } | { kind: 'ended'; sessionId: string };

function useVoiceConfigured(slug: string | null): boolean {
  const { client } = useServices();
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    setConfigured(false);
    if (!slug) return;
    let live = true;
    client.call('talk.voice', { slug }).then(
      (result) => {
        if (live && result.kind === 'done') setConfigured(result.data.configured === true);
      },
      () => {
        // Not reachable or not allowed: say nothing about voice.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug]);
  return configured;
}

export function Talk() {
  const { slug } = useSelection();
  // A new receptionist starts a new test.
  return <TalkWith key={slug ?? ''} slug={slug} />;
}

function TalkWith({ slug }: { slug: string | null }) {
  const { client, openStream } = useServices();
  const voice = useVoiceConfigured(slug);
  const [store] = useState(createEventStore);
  const events = useEvents(store);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [outcome, setOutcome] = useState<TalkOutcome | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionId = phase.kind === 'idle' ? null : phase.sessionId;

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
    setOutcome(result);
    setPhase({ kind: 'ended', sessionId: id });
  };

  async function start() {
    if (!slug) return;
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const result = await client.call('talk.start', { slug });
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
    <section aria-labelledby="screen-title" className="talk-screen">
      <h1 id="screen-title">Talk</h1>
      <p className="talk-caller">{CALLER_NOTE}</p>
      {voice ? <p className="small muted talk-voice">{VOICE_NOTE}</p> : null}
      {!slug ? (
        <EmptyState title="No receptionist">Choose a receptionist to talk to.</EmptyState>
      ) : (
        <>
          {sessionId ? (
            <div className="live" data-session={sessionId}>
              <div className="conversation-body">
                {slug && (
                  <CharacterPanel
                    key={JSON.stringify([slug, sessionId])}
                    slug={slug}
                    state={view?.characterState ?? 'idle'}
                  />
                )}
                <LiveTranscript key={sessionId} lines={view?.lines ?? []} />
              </div>
            </div>
          ) : null}
          {outcome ? <StatusLine tone="info">{talkOutcomeLine(outcome)}</StatusLine> : null}
          {error ? <StatusLine tone="bad">{error}</StatusLine> : null}
          {phase.kind === 'open' ? (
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
            <Button disabled={busy} onClick={start}>
              {phase.kind === 'ended' ? 'Start another' : 'Start'}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
