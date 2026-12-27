// The live panel's header: the accent dot, "Live call", the elapsed time, the caller label (outside
// text, so through `UntrustedText`), the short call id, the channel, the monitor and, once the call ended,
// how it was recorded. A typed caller the operator vouched for (PANT-3005) is marked so.
// The clock is injectable (`now`) so tests and replays control time; the timer freezes at the end.
import { useEffect, useState } from 'react';
import { UntrustedText } from '../components/UntrustedText';
import { NUMBER_CHECK_WORDS, numberCheckBadge } from './number-check';
import type { SessionView } from './reduce';
import { channelText, clock, shortId, VERDICTS, words } from './text';

export type Clock = () => number;

function elapsed(view: SessionView, now: number): number | null {
  const start = view.session.startedAt;
  if (view.outcome) {
    if (start !== null && view.outcome.endedAt !== null) return view.outcome.endedAt - start;
    return view.outcome.durationMs ?? null;
  }
  return start === null ? null : now - start;
}

/** The time now, read again every second while `running`. */
export function useNow(now: Clock, running: boolean): number {
  const [time, setTime] = useState(now);
  useEffect(() => {
    if (!running) return;
    setTime(now());
    const timer = setInterval(() => setTime(now()), 1000);
    return () => clearInterval(timer);
  }, [now, running]);
  return time;
}

export function LiveHeader({ view, now = Date.now }: { view: SessionView; now?: Clock }) {
  const ended = view.outcome !== null;
  const time = useNow(now, !ended);
  const ms = elapsed(view, time);
  const { session, verdict, recording } = view;
  const monitor = verdict && verdict.verdict !== 'allow' ? words(verdict.verdict, VERDICTS) : 'monitor ok';
  return (
    <header className="live-h">
      <div className="live-title">
        <span className={ended ? 'dot ended' : 'dot'} aria-hidden="true" />
        <strong>
          {session.meeting ? (ended ? 'Meeting over' : 'Live meeting') : ended ? 'Call ended' : 'Live call'}
        </strong>
        {session.meeting ? <span className="badge info">Meeting</span> : null}
        {session.vouchedBy === 'terminal' ? (
          <span
            className="badge info"
            data-vouched-by="terminal"
            title="The operator vouched for this caller at the terminal"
          >
            Vouched at the terminal
          </span>
        ) : null}
        {session.numberCheck ? (
          <span className={numberCheckBadge(session.numberCheck)} data-number-check={session.numberCheck}>
            {NUMBER_CHECK_WORDS[session.numberCheck]}
          </span>
        ) : null}

        {view.elevated && !ended ? (
          <span className="badge info" data-elevated="true">
            Elevated
          </span>
        ) : null}
        <span role="timer" aria-label={session.meeting ? 'Time in the meeting' : 'Call time'} className="live-timer">
          {ms === null ? '--:--' : clock(ms)}
        </span>
      </div>
      {session.caller ? (
        <div className="live-caller">
          <UntrustedText
            inline
            text={session.caller.text}
            source={session.caller.source}
            truncated={session.caller.truncated}
          />
        </div>
      ) : null}
      {session.listedAs ? (
        <div className="live-caller" data-listed-as="true">
          <UntrustedText
            inline
            label="Listed as"
            text={session.listedAs.text}
            source={session.listedAs.source}
            truncated={session.listedAs.truncated}
          />
        </div>
      ) : null}
      <p className="small muted live-meta">
        <span>call {shortId(session.id)}</span>
        {session.channel && !session.meeting ? <span> · {channelText(session.channel)}</span> : null}
        {/* While the call is live, RecordingToggle says it, with its control. */}
        {ended ? (
          <span>
            {' '}
            ·{' '}
            {recording === 'stopped'
              ? 'recording stopped'
              : recording !== 'recording'
                ? 'not recording'
                : view.recordingMode === 'transcript_only'
                  ? 'transcript only'
                  : 'recording'}
          </span>
        ) : null}
        {ended && view.recordingNeverConfirmed ? (
          <span className="warn" data-recording-carrier="never_confirmed">
            {' '}
            · the carrier never confirmed that the audio recording stopped
          </span>
        ) : null}
        <span className={verdict && verdict.verdict !== 'allow' ? 'live-monitor warn' : 'live-monitor'}>
          {' '}
          · {monitor}
        </span>
      </p>
    </header>
  );
}
