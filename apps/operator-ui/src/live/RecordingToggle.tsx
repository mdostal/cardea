// The recording of a live call (ui-recording-toggle, D26): how it is recorded now, and the operator's
// stop or start. What it shows follows the event stream alone. "Start recording" is offered only where
// the call can record audio and never after the caller asked to stop; the server decides again.
import { useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { ConfirmSheet } from './ConfirmSheet';
import type { SessionView } from './reduce';
import { RECORDING_REFUSALS, refusalText } from './text';

/** How the call is recorded, in a few words. */
export function recordingLine(view: Pick<SessionView, 'recording' | 'recordingMode' | 'recordingReason'>): string {
  if (view.recording === null) return 'Recording: not known';
  if (view.recording === 'stopped') {
    return view.recordingReason === 'caller_request' ? 'Recording: stopped by the caller' : 'Recording: stopped by you';
  }
  if (view.recordingMode !== 'transcript_only') return 'Recording: on';
  return view.recordingReason === 'carrier_failed'
    ? 'Recording: transcript only, the carrier did not start the audio'
    : 'Recording: transcript only';
}

/** The warning while the carrier has not confirmed a stop; null when there is nothing to warn about. */
export function carrierWarning(view: Pick<SessionView, 'recordingCarrier'>): string | null {
  if (view.recordingCarrier === 'unconfirmed') {
    return 'The carrier has not confirmed that the audio recording stopped. Cardea is trying again.';
  }
  if (view.recordingCarrier === 'never_confirmed') {
    return 'The carrier never confirmed that the audio recording stopped. Check the recording at the carrier.';
  }
  return null;
}

const SHEETS = {
  stop: {
    title: 'Stop recording this call?',
    detail: 'Nothing said after this is kept, not even as text.',
    action: 'Stop recording',
  },
  start: {
    title: 'Start recording this call?',
    detail: 'The caller hears first that the call is being recorded.',
    action: 'Start recording',
  },
} as const;

export function RecordingToggle({ slug, view }: { slug: string; view: SessionView }) {
  const { client } = useServices();
  const [asking, setAsking] = useState<{ change: 'stop' | 'start'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const answer = useRef<((accepted: boolean) => void) | null>(null);

  const can = (control: string) => view.session.controls.includes(control);
  const callerSaidNo = view.recording === 'stopped' && view.recordingReason === 'caller_request';
  const canStart =
    can('start_recording') &&
    !callerSaidNo &&
    (view.recording === 'stopped' || view.recordingMode === 'transcript_only');
  // A transcript alone can be stopped too: it is text that is kept.
  const canStop = can('stop_recording') && view.recording === 'recording';

  const reply = (accepted: boolean) => {
    answer.current?.(accepted);
    answer.current = null;
    setAsking(null);
  };
  // A call that ends under an open question answers it with no.
  useEffect(() => () => answer.current?.(false), []);

  const state = `${view.recording} ${view.recordingMode} ${view.recordingReason}`;
  const warning = carrierWarning(view);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it is the change that clears the message
  useEffect(() => setProblem(null), [state]);

  const press = async (wanted: 'stop' | 'start') => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const confirm = (text: string) =>
      new Promise<boolean>((resolve) => {
        answer.current = resolve;
        setAsking({ change: wanted, text });
      });
    const ref = { slug, session_id: view.session.id };
    try {
      if (wanted === 'stop') await client.call('calls.recording.stop', ref, { confirm });
      else await client.call('calls.recording.start', ref, { confirm });
    } catch (error) {
      const failed = error instanceof OperationError ? error : new OperationError('', '', 0);
      if (failed.code !== 'confirm_declined') {
        setProblem(refusalText(failed.code, failed.message, RECORDING_REFUSALS));
      }
    } finally {
      setBusy(false);
    }
  };

  const button = (wanted: 'stop' | 'start') => (
    <Button data-control={`recording-${wanted}`} variant="secondary" aria-disabled={busy} onClick={() => press(wanted)}>
      {SHEETS[wanted].action}
    </Button>
  );

  return (
    <section className="recording" aria-label="Recording" data-recording={view.recording ?? 'unknown'}>
      <p className="recording-state small" role="status">
        {recordingLine(view)}
      </p>
      {warning ? (
        <div data-recording-carrier={view.recordingCarrier}>
          <StatusLine tone="warn">{warning}</StatusLine>
        </div>
      ) : null}
      {canStart ? button('start') : null}
      {canStop ? button('stop') : null}
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
      {asking ? <ConfirmSheet {...SHEETS[asking.change]} text={asking.text} onAnswer={reply} /> : null}
    </section>
  );
}
