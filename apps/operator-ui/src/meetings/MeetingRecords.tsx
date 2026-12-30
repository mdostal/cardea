// How Cardea got into one meeting, or did not (PANT-4311), and where the meeting service's own transcript of it stands
// (PANT-4312): fixed words, never anything from the meeting. The lines themselves are in the transcript, each with the
// service it is from.
import { useCallback, useEffect, useState } from 'react';
import type { MeetingRecord, ServiceTranscriptStatus } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { refusal } from './text';
import { wayLabel } from './way-labels';

export function MeetingRecords({ slug, meeting }: { slug: string; meeting: MeetingRecord }) {
  const { client } = useServices();
  const { id } = meeting;
  const [status, setStatus] = useState<ServiceTranscriptStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(
    () =>
      client.call('meetings.transcript.status', { slug, id }).then(
        (result) => void (result.kind === 'done' && setStatus(result.data)),
        // An older service has none; the rest of the page stands.
        () => setStatus(null),
      ),
    [client, slug, id],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const ask = async () => {
    setProblem(null);
    try {
      const result = await client.call('meetings.transcript.fetch', { slug, id });
      if (result.kind === 'done') setStatus(result.data);
    } catch (error) {
      setProblem(refusal(error, 'It was not asked for; try again.'));
    }
  };
  const tried = meeting.ways_tried ?? [];
  const told = status !== null && status.state !== 'none' && status.state !== 'objected';
  if (tried.length === 0 && !meeting.nothing_more && !told) return null;
  return (
    <section aria-label="How it got in">
      {tried.length > 0 ? (
        <ol className="small" aria-label="Ways tried">
          {tried.map(({ way, says, at }) => (
            <li key={`${at} ${way} ${says}`}>
              {wayLabel(way)}: {says}
            </li>
          ))}
        </ol>
      ) : null}
      {meeting.nothing_more ? <StatusLine tone="info">{meeting.nothing_more}</StatusLine> : null}
      {told ? (
        <div data-transcript={status.state}>
          <p className="small">{status.says}</p>
          {status.stays ? <p className="small muted">{status.stays}</p> : null}
          {status.can_ask ? <Button onClick={() => void ask()}>Look for that transcript now</Button> : null}
        </div>
      ) : null}
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
    </section>
  );
}
