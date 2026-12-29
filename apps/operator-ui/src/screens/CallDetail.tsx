// One call: how it ended and why, where it ran (channel, runtime, model), the short rules hash, the
// counters and the recording state from `calls.show`; the transcript through the shared `Transcript`;
// the event lines (forward attempted and its result, takeover, recording) from `calls.events` when that
// operation answers, hidden otherwise; and a link to the message the call left.
//
// The transcript and summary are caller-derived: they arrive only in the envelope's `untrusted` part
// and are drawn only through `UntrustedText`. A token without `read_sensitive` sees the fixed
// "may not read transcripts" line instead, with the outcome and counters still shown. A forward names
// its target by id through `targetLabel`, so no target's number reaches the page. A call recorded with
// audio has a player and a play button on each timed line (`records/Playback`); one kept as text only
// says "Transcript only".
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import type { StreamEvent } from '../api/events';
import { type CallRecord, type CallSummary, type Untrusted, untrustedAt } from '../api/operations';
import { HandledBy } from '../app/Face';
import { useScope } from '../app/scope';
import { useSelection, useServices } from '../app/services';
import { EmptyState } from '../components/EmptyState';
import { Failed, Loading } from '../components/Loading';
import { Transcript } from '../components/Transcript';
import { UntrustedCard, UntrustedText } from '../components/UntrustedText';
import { NUMBER_CHECK_WORDS } from '../live/number-check';
import { type EventLine, reduceEvents } from '../live/reduce';
import { eventLineText, shortId } from '../live/text';
import { CallReviewPanel } from '../records/CallReview';
import { CallScorePanel } from '../records/CallScore';
import { CallWantedPanel } from '../records/CallWanted';
import { ComparisonPanel } from '../records/Comparison';
import { NotesPanel } from '../records/Notes';
import { recordingOffset, usePlayback } from '../records/Playback';
import { channelName, outcomeWords, recordingWords } from '../records/plain';
import {
  counterLabel,
  duration,
  MAX_PAGE,
  outcomeDetail,
  outcomeTone,
  shortHash,
  WITHHELD,
  whenInList,
} from '../records/text';
import { turnEvents } from '../records/turns';
import { useLines } from '../records/useLines';
import { readable } from './PhoneLine';

const CALLER_MARK = 'As the caller said it';

export const SUMMARY_LABEL = 'Summary written by Cardea from the call, untrusted';

/** The event lines the detail lists; decisions and monitor verdicts are in the outcome already. */
const LISTED = new Set<EventLine['event']>(['forward', 'forward_result', 'takeover', 'recording']);

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'missing' }
  | { kind: 'call'; call: CallRecord | CallSummary; untrusted: Untrusted; withheld: boolean };

function useCall(slug: string | null, id: string): { loaded: Loaded; retry(): void } {
  const { client } = useServices();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` changes only to read the call again.
  useEffect(() => {
    setLoaded({ kind: 'loading' });
    if (!slug) return;
    let live = true;
    const fromList = async () => {
      // Without access to the call itself, the list still says how it ended.
      const result = await client.call('calls.list', { slug, limit: MAX_PAGE });
      const call = result.kind === 'done' ? result.data.calls.find((c) => c.id === id) : undefined;
      return call ? ({ kind: 'call', call, untrusted: {}, withheld: true } as const) : ({ kind: 'missing' } as const);
    };
    client
      .call('calls.show', { slug, id })
      .then(
        (result): Promise<Loaded> | Loaded =>
          result.kind === 'done'
            ? {
                kind: 'call',
                call: result.data.call,
                untrusted: result.untrusted,
                withheld: result.data.call.sensitive_withheld,
              }
            : { kind: 'failed' },
        (error: unknown) =>
          error instanceof OperationError && error.code === 'forbidden' ? fromList() : Promise.reject(error),
      )
      .then(
        (next) => live && setLoaded(next),
        () => live && setLoaded({ kind: 'failed' }),
      );
    return () => {
      live = false;
    };
  }, [client, slug, id, round]);
  return { loaded, retry: () => setRound((n) => n + 1) };
}

/** The forward, takeover and recording lines from `calls.events`; null when the operation is not there. */
function useEventLines(slug: string | null, id: string, enabled: boolean) {
  const { client } = useServices();
  const [delays, setDelays] = useState<{ turn: number; ms: number }[]>([]);
  const [lines, setLines] = useState<EventLine[] | null>(null);
  useEffect(() => {
    setLines(null);
    setDelays([]);
    if (!slug || !enabled) return;
    let live = true;
    client.call('calls.events', { slug, call_id: id, limit: MAX_PAGE }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        const events: StreamEvent[] = result.data.events.map((event) => ({ ...event, untrusted: {} }));
        setDelays(
          events.flatMap(({ type, data }) =>
            type === 'runtime.signal' &&
            data.signal === 'reply_delay' &&
            typeof data.turn === 'number' &&
            typeof data.ms === 'number'
              ? [{ turn: data.turn, ms: data.ms }]
              : [],
          ),
        );
        const found = reduceEvents(events).sessions.flatMap((view) => view.lines);
        setLines(found.filter((line): line is EventLine => line.kind === 'event' && LISTED.has(line.event)));
      },
      () => {
        // No `calls.events` on this install, or no access: the event list stays hidden.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug, id, enabled]);
  return { lines, delays };
}

/** The caller's name and number from the message the call left, both outside text. */
function useCaller(
  slug: string | null,
  messageId: string | null,
): { name?: Untrusted[string]; number?: Untrusted[string] } {
  const { client } = useServices();
  const [caller, setCaller] = useState<{ name?: Untrusted[string]; number?: Untrusted[string] }>({});
  useEffect(() => {
    setCaller({});
    if (!slug || !messageId) return;
    let live = true;
    client.call('messages.show', { slug, id: messageId }).then(
      (result) => {
        if (!live || result.kind !== 'done') return;
        setCaller({
          name: untrustedAt(result.untrusted, 'message.caller_name'),
          number: untrustedAt(result.untrusted, 'message.callback_number'),
        });
      },
      () => {
        // The message is not readable here; the call shows without a caller label.
      },
    );
    return () => {
      live = false;
    };
  }, [client, slug, messageId]);
  return caller;
}

/** The transcript with the call's recording: a player, and a play button on each line with a time. */
function PlayableTranscript({ slug, call, turns }: { slug: string; call: CallRecord; turns: readonly StreamEvent[] }) {
  const { playAt, time, player } = usePlayback(slug, call.id, call.audio_lead_ms);
  const playingSeq = useMemo(() => {
    if (time === null) return null;
    let found: number | null = null;
    let reached = -1;
    for (const turn of turns) {
      const atMs = turn.data.atMs;
      if (typeof atMs !== 'number') continue;
      const offset = recordingOffset(atMs, call.audio_lead_ms);
      if (offset <= time && offset >= reached) {
        found = turn.seq;
        reached = offset;
      }
    }
    return found;
  }, [time, turns, call.audio_lead_ms]);
  return (
    <>
      {player}
      <Transcript events={turns} playback={{ onPlay: playAt, playingSeq }} />
    </>
  );
}

function isRecord(call: CallRecord | CallSummary): call is CallRecord {
  return 'rules_hash' in call;
}

export function CallDetail({ id }: { id: string }) {
  const { slug } = useSelection();
  const scope = useScope();
  const { loaded, retry } = useCall(slug, id);
  const call = loaded.kind === 'call' ? loaded.call : null;
  const withheld = loaded.kind === 'call' && loaded.withheld;
  const phoneLines = useLines();
  const { lines, delays } = useEventLines(slug, id, loaded.kind === 'call' && !withheld);
  const caller = useCaller(slug, withheld ? null : (call?.message_id ?? null));
  const turns = useMemo(
    () => (loaded.kind === 'call' && isRecord(loaded.call) ? turnEvents(loaded.call, loaded.untrusted) : []),
    [loaded],
  );

  const back = (
    <p className="small">
      <Link href={scope.back}>‹ Conversations</Link>
    </p>
  );

  if (loaded.kind !== 'call' || !call) {
    return (
      <section aria-labelledby="screen-title" className="call-detail">
        {back}
        <h1 id="screen-title">Call</h1>
        {loaded.kind === 'loading' ? <Loading what="the call" lines={6} /> : null}
        {loaded.kind === 'failed' ? <Failed retry={retry}>This call could not be read.</Failed> : null}
        {loaded.kind === 'missing' ? <EmptyState title="No such call" /> : null}
      </section>
    );
  }

  const outcome = outcomeDetail(call.outcome);
  // The name from the call itself, else from the message it left (an older service).
  const name = untrustedAt(loaded.untrusted, 'call.caller_name') ?? caller.name;
  const summary = untrustedAt(loaded.untrusted, 'call.summary');
  // The phone company's listing for the number (CNAM, PANT-3641): anyone can register any name, so it proves nothing.
  const listed = untrustedAt(loaded.untrusted, 'call.listed_as');
  const from = untrustedAt(loaded.untrusted, 'call.caller_number');
  const line = phoneLines.find((one) => one.id === call.line_id);
  const record = isRecord(call) ? call : null;
  const audible = record !== null && record.recording_mode === 'audio' && record.audio_recording_id !== null;

  return (
    <section aria-labelledby="screen-title" className="call-detail" data-call={call.id}>
      {back}
      {name?.text ? (
        <UntrustedCard mark={CALLER_MARK}>
          <h1 id="screen-title">
            <UntrustedText inline bare text={name.text} source="party" truncated={name.truncated} />
          </h1>
        </UntrustedCard>
      ) : (
        <h1 id="screen-title">{channelName(call)}</h1>
      )}
      <p className="call-when small muted">
        {name?.text ? `${channelName(call)} · ` : null}
        <time dateTime={call.started_at}>{whenInList(call.started_at)}</time> ·{' '}
        {duration(call.started_at, call.ended_at)}
        {line && phoneLines.length > 1 ? ` · ${line.name}` : null}
      </p>
      {scope.several && slug ? (
        <p className="call-by">
          <HandledBy slug={slug} />
        </p>
      ) : null}
      {from?.text ? (
        <section className="call-caller" aria-label="Called from">
          <UntrustedText inline label="Called from" text={readable(from.text)} source={from.source} />
        </section>
      ) : null}
      {caller.number ? (
        <section className="call-caller" aria-label="Caller">
          <UntrustedText
            inline
            label="Number to call back"
            text={caller.number.text}
            source="party"
            truncated={caller.number.truncated}
          />
        </section>
      ) : null}
      {listed?.text ? (
        <section className="call-caller" aria-label="Listed as" data-listed-as="true">
          <UntrustedText inline label="Listed as" text={listed.text} source="carrier" truncated={listed.truncated} />
        </section>
      ) : null}
      <section aria-label="Outcome" className={`call-outcome ${outcomeTone(call.outcome)}`}>
        <h2>{outcomeWords(call.outcome)}</h2>
        {outcome.detail && call.outcome.kind !== 'ended' ? <p className="detail">{outcome.detail}</p> : null}
      </section>
      {summary && !withheld ? (
        <UntrustedText text={summary.text} source="summary" truncated={summary.truncated} label={SUMMARY_LABEL} />
      ) : null}
      {!withheld && record?.companion?.length ? (
        <section aria-label="Private assistant history">
          <h2>Private assistant history</h2>
          <ol>
            {record.companion.map((entry, i) => {
              const path = `call.companion[${i}]`;
              const words =
                untrustedAt(loaded.untrusted, `${path}.note`) ?? untrustedAt(loaded.untrusted, `${path}.line`);
              const label = [
                entry.note_id,
                entry.line_id,
                entry.kind,
                entry.reply,
                entry.state,
                entry.via,
                entry.reason,
              ]
                .filter(Boolean)
                .join(' · ')
                .replaceAll('_', ' ');
              return (
                <li key={entry.seq}>
                  <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString()}</time> {label}
                  {words ? (
                    <UntrustedText
                      text={words.text}
                      source={words.source}
                      truncated={words.truncated}
                      label="Assistant"
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
      {!withheld && slug ? <NotesPanel key={`notes:${slug}:${id}`} slug={slug} id={id} /> : null}
      <h2>Transcript</h2>
      {withheld ? (
        <p className="withheld">{WITHHELD}</p>
      ) : (
        <>
          {record?.transcript === null ? <p className="muted">No transcript was stored for this call.</p> : null}
          {record && !audible ? <p className="small muted transcript-only">Transcript only</p> : null}
          {record && audible && slug ? (
            <PlayableTranscript key={`${slug}:${record.id}`} slug={slug} call={record} turns={turns} />
          ) : (
            <Transcript events={turns} />
          )}
          {record?.transcript_stopped_at_turn != null ? (
            <p className="small muted">
              Recording stopped at turn {record.transcript_stopped_at_turn}; later turns were not stored.
            </p>
          ) : null}
        </>
      )}
      {delays.length > 0 && (
        <section aria-label="Reply times">
          <h2>Reply times</h2>
          <p>From your last word to the first sound sent to your browser.</p>
          <ul>
            {delays.map(({ turn, ms }) => (
              <li key={turn}>
                Turn {turn} · {ms} ms
              </li>
            ))}
          </ul>
        </section>
      )}
      {lines && lines.length > 0 ? (
        <section aria-label="Events" className="call-events">
          <h2>Events</h2>
          <ol>
            {lines.map((line) => (
              <li key={line.seq}>{eventLineText(line)}</li>
            ))}
          </ol>
        </section>
      ) : null}
      {call.message_id ? (
        <p>
          <Link href="/messages">Open message</Link>
        </p>
      ) : null}
      {slug ? (
        // One press on the caller, in sight, apart from the review of the receptionist below (PANT-4179).
        <CallWantedPanel key={`wanted:${slug}:${id}`} slug={slug} id={id} wanted={'wanted' in call ? (call.wanted ?? null) : null} />
      ) : null}
      {slug ? (
        // Rating and scoring a call come after reading it, one step further (PANT-3425).
        <details className="call-check">
          <summary>Rate, score and compare this call</summary>
          <CallReviewPanel key={`review:${slug}:${id}`} slug={slug} id={id} withheld={withheld} />
          {!withheld ? <CallScorePanel key={`score:${slug}:${id}`} slug={slug} id={id} /> : null}
          {!withheld ? <ComparisonPanel key={JSON.stringify([slug, id])} slug={slug} id={id} /> : null}
        </details>
      ) : null}
      <dl className="call-facts">
        <dt>Recording</dt>
        <dd>{recordingWords(call.recording_state)}</dd>
        {call.number_check ? (
          <>
            <dt>Caller number</dt>
            <dd data-number-check={call.number_check}>{NUMBER_CHECK_WORDS[call.number_check]}</dd>
          </>
        ) : null}
        {call.vouched_by === 'terminal' ? (
          <>
            <dt>Vouched by</dt>
            <dd data-vouched-by="terminal">the operator, at the terminal</dd>
          </>
        ) : null}
      </dl>
      {/* Ids, the model and the rules hash: for a developer, closed until someone opens it (PANT-3419). */}
      <details className="technical" data-testid="technical-details">
        <summary>Technical details</summary>
        <dl className="call-facts">
          <dt>Call</dt>
          <dd>{shortId(call.id)}</dd>
          <dt>Outcome code</dt>
          <dd>{outcome.title.toLowerCase()}</dd>
          <dt>Channel</dt>
          <dd>{call.channel_id}</dd>
          <dt>Runtime</dt>
          <dd>{call.runtime_id}</dd>
          <dt>Model</dt>
          <dd>{call.model_id}</dd>
          {record ? (
            <>
              <dt>Rules</dt>
              <dd title={record.rules_hash}>{shortHash(record.rules_hash)}</dd>
              {Object.entries(record.counters).map(([name, value]) => (
                <div key={name} className="counter">
                  <dt>{counterLabel(name)}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </>
          ) : null}
          <dt>Recording state</dt>
          <dd>{call.recording_state}</dd>
        </dl>
      </details>
    </section>
  );
}
