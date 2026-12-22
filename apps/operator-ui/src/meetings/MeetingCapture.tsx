// Local capture of one meeting (PANT-2762, D97), under its details: hear it from the operator's own
// machine with no bot in it. Room audio starts only once the operator says how they told everyone, and
// after the confirmation; an objection or a removal keeps it off for good, leaving voice notes only.
// Who spoke and what they said are outside text, shown as marked text and never as markup.
//
// The notetaker fallback (PANT-2763): one tap says the notetaker was removed or never invited, and an
// offer of local capture stands until the operator starts a capture or says no. A tap never opens audio,
// and a removal counts as an objection, so room audio stays off and voice notes remain.
import { useCallback, useEffect, useId, useState } from 'react';
import { type Confirm, OperationError } from '../api/client';
import type {
  CaptureNotice,
  CaptureStatus,
  CaptureStopReason,
  CaptureTracks,
  FallbackStatus,
  Untrusted,
} from '../api/operations';
import { untrustedAt } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { ConfirmButton } from '../components/ConfirmButton';
import { StatusLine } from '../components/StatusLine';
import { UntrustedText } from '../components/UntrustedText';
import { when } from '../records/text';
import { refusal } from './text';

export const CAPTURE_NAME_LABEL = 'Speaker, as the meeting names them, untrusted data';
export const CAPTURE_TEXT_LABEL = 'What was said, untrusted data';

const NOTICES: Record<CaptureNotice, string> = {
  chat: 'I posted it in the meeting chat',
  aloud: 'I said it aloud',
};

const OBJECTED: Record<'objection' | 'removed', string> = {
  objection: 'Someone objected, so the room audio of this meeting is never captured again.',
  removed:
    'The receptionist or the notetaker was removed from this meeting, or kept out of it, so its room audio is not captured.',
};

const SPEAKERS = { operator: 'You', unknown: 'Someone in the meeting' } as const;

export function MeetingCapture({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [fallback, setFallback] = useState<FallbackStatus | null>(null);
  const [shown, setShown] = useState<{ status: CaptureStatus; untrusted: Untrusted } | null>(null);
  const [notice, setNotice] = useState<CaptureNotice | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const group = useId();

  const load = useCallback(async () => {
    try {
      const result = await client.call('meetings.capture.status', { slug, id });
      if (result.kind === 'done') setShown({ status: result.data, untrusted: result.untrusted });
    } catch (error) {
      setProblem(refusal(error, 'Local capture is not available now.'));
    }
    try {
      const result = await client.call('meetings.fallback.status', { slug, id });
      if (result.kind === 'done') setFallback(result.data);
    } catch {
      // Without the fallback the capture controls still work; the one tap is just not offered.
      setFallback(null);
    }
  }, [client, slug, id]);

  /** The one tap: the notetaker is out. It opens nothing. */
  const report = async (what: 'removed' | 'not_invited') => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.call('meetings.fallback.report', { slug, id, what });
    } catch (error) {
      setProblem(refusal(error, 'That was not recorded; try again.'));
    }
    await load();
    setBusy(false);
  };

  const dismiss = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.call('meetings.fallback.dismiss', { slug, id });
    } catch (error) {
      setProblem(refusal(error, 'The offer was not dismissed; try again.'));
    }
    await load();
    setBusy(false);
  };

  useEffect(() => {
    void load();
  }, [load]);

  const start = (tracks: CaptureTracks) => async (confirm: Confirm) => {
    setProblem(null);
    try {
      const input = tracks === 'mic' ? { slug, id, tracks } : { slug, id, tracks, ...(notice ? { notice } : {}) };
      await client.call('meetings.capture.start', input, { confirm });
      setNotice(null);
    } catch (error) {
      // Not confirmed: nothing was opened, and nothing needs saying.
      if (!(error instanceof OperationError && error.code === 'confirm_declined')) {
        setProblem(refusal(error, 'Capture did not start. Nothing was opened.'));
      }
    }
    await load();
  };

  const stop = async (reason: CaptureStopReason) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.call('meetings.capture.stop', { slug, id, reason });
    } catch (error) {
      setProblem(refusal(error, 'Capture did not stop; try again.'));
    }
    await load();
    setBusy(false);
  };

  const status = shown?.status;
  return (
    <section className="meeting-capture" aria-label="Local capture">
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
      {status === undefined ? (
        problem ? null : (
          <p className="small muted">Loading local capture…</p>
        )
      ) : status.capturing ? (
        <>
          <StatusLine still tone="ok">
            {status.tracks === 'mic'
              ? 'Your microphone is being transcribed, as your own voice notes.'
              : 'This meeting is being heard from this machine: the meeting app and your microphone.'}
          </StatusLine>
          <div className="actions">
            <Button variant="danger" aria-disabled={busy} onClick={() => void stop('done')}>
              Stop capture
            </Button>
            {status.tracks === 'mic' ? null : (
              <>
                <Button variant="danger" aria-disabled={busy} onClick={() => void stop('objection')}>
                  Someone objected: stop
                </Button>
                <Button variant="danger" aria-disabled={busy} onClick={() => void stop('removed')}>
                  I was removed: stop
                </Button>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          {fallback?.offer ? (
            <section className="meeting-fallback" aria-label="Notetaker out">
              <StatusLine still tone="warn">
                {fallback.objection
                  ? 'Your notetaker is out of this meeting. Capture locally? A removal counts as an objection, so only your own voice notes can be kept.'
                  : 'Your notetaker is not in this meeting. Capture locally? Nothing starts until you say so.'}
              </StatusLine>
              <p className="small">{fallback.offer}</p>
              <div className="actions">
                <Button variant="secondary" aria-disabled={busy} onClick={() => void dismiss()}>
                  No local capture
                </Button>
              </div>
            </section>
          ) : fallback && fallback.signal === null ? (
            <div className="actions">
              <Button variant="secondary" aria-disabled={busy} onClick={() => void report('removed')}>
                My notetaker was removed
              </Button>
              <Button variant="secondary" aria-disabled={busy} onClick={() => void report('not_invited')}>
                My notetaker was not invited
              </Button>
            </div>
          ) : null}
          {status.objected ? (
            <StatusLine still tone="warn">
              {OBJECTED[status.objected]} You can still keep your own voice notes.
            </StatusLine>
          ) : (
            <>
              <p className="small">
                Hear this meeting from this machine, with no bot in it. Tell everyone first, in the meeting chat from
                your own account or aloud:
              </p>
              <p className="dialog-text">{status.notice_line}</p>
              <fieldset>
                <legend className="small">How you told everyone</legend>
                {(Object.keys(NOTICES) as CaptureNotice[]).map((value) => (
                  <label key={value} className="small">
                    <input
                      type="radio"
                      name={group}
                      value={value}
                      checked={notice === value}
                      onChange={() => setNotice(value)}
                    />{' '}
                    {NOTICES[value]}
                  </label>
                ))}
              </fieldset>
            </>
          )}
          <div className="actions">
            {status.objected ? null : (
              <ConfirmButton label="Capture this meeting" disabled={notice === null} run={start('room_and_mic')} />
            )}
            <ConfirmButton label="Voice notes only" variant="secondary" run={start('mic')} />
          </div>
        </>
      )}
      {status && status.segments > 0 ? (
        <>
          <p className="small">
            {status.segments === 1 ? '1 segment' : `${status.segments} segments`} transcribed. What people said is shown
            as data.
          </p>
          <ol className="meeting-chat-list">
            {status.recent.map((segment, index) => {
              const name = untrustedAt(shown?.untrusted ?? {}, `recent[${index}].name`);
              const text = untrustedAt(shown?.untrusted ?? {}, `recent[${index}].text`);
              return (
                <li key={segment.seq} data-seq={segment.seq} data-speaker={segment.speaker}>
                  <p className="small muted">
                    <time dateTime={segment.at}>{when(segment.at)}</time>{' '}
                    {segment.speaker === 'named' ? null : SPEAKERS[segment.speaker]}
                  </p>
                  {segment.speaker === 'named' && name ? (
                    <UntrustedText
                      inline
                      text={name.text}
                      source="party"
                      truncated={name.truncated}
                      label={CAPTURE_NAME_LABEL}
                    />
                  ) : null}
                  {text ? (
                    <UntrustedText
                      text={text.text}
                      source="party"
                      truncated={text.truncated}
                      label={CAPTURE_TEXT_LABEL}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </>
      ) : null}
    </section>
  );
}
