// Cover for me (s19), on a meeting still to come or under way: whether the receptionist only takes notes
// when the operator is late, or covers for them, and after how many minutes. The role's mode is a
// protected setting changed in the terminal; here a meeting can only follow it, take notes, or ask for
// cover where its role allows it, and the server's sentence says why when it does not.
import { useCallback, useEffect, useId, useState } from 'react';
import type { CoverMode, CoverSay, CoverView } from '../api/operations';
import { useServices } from '../app/services';
import { Button } from '../components/Button';
import { StatusLine } from '../components/StatusLine';
import { refusal } from './text';

type Choice = CoverMode | 'unset';

const DOES: Record<CoverMode, string> = { notes: 'it takes notes only', cover: 'it covers for you' };

/** What the card says once the operator told it ahead of time (s19-ask-first). */
const SAID: Record<CoverSay, string> = {
  late: 'It starts without asking you once somebody is there.',
  wait: 'It waits for you and takes notes only.',
};

/** What the card says the meeting does, from the effective values. */
export function coverText(cover: CoverView): string {
  const whose = cover.mode_from === 'meeting' ? 'for this meeting' : 'as the receptionist is set';
  return `If you are ${cover.after_minutes} minutes late, ${DOES[cover.mode]} (${whose}).`;
}

export function MeetingCover({ slug, id }: { slug: string; id: string }) {
  const { client } = useServices();
  const [cover, setCover] = useState<CoverView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<CoverSay | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useId();

  const load = useCallback(async () => {
    try {
      const result = await client.call('meetings.cover.status', { slug, id });
      if (result.kind === 'done') setCover(result.data.cover);
    } catch {
      // Without its status the card says nothing about cover; the rest of the card still works.
      setCover(null);
    }
  }, [client, slug, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const pick = async (mode: Choice) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await client.call('meetings.cover', { slug, id, mode });
      if (result.kind === 'done') setCover(result.data.cover);
    } catch (error) {
      setProblem(refusal(error));
    }
    setBusy(false);
  };

  const say = async (word: CoverSay) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await client.call('meetings.cover.say', { slug, id, say: word });
      if (result.kind === 'done') setSaid(result.data.say);
    } catch (error) {
      setProblem(refusal(error));
    }
    setBusy(false);
  };

  if (cover === null) return null;
  const chosen: Choice = cover.mode_from === 'meeting' ? cover.mode : 'unset';
  return (
    <div className="meeting-cover small" data-cover={cover.mode}>
      <p>{coverText(cover)}</p>
      <label htmlFor={field}>When you are late </label>
      <select
        id={field}
        className="field"
        value={chosen}
        aria-disabled={busy}
        onChange={(event) => void pick(event.target.value as Choice)}
      >
        <option value="unset">As the receptionist is set</option>
        <option value="notes">Notes only</option>
        <option value="cover">Cover for me</option>
      </select>
      {cover.mode === 'cover' ? (
        <div className="row">
          <Button variant="secondary" disabled={busy} onClick={() => void say('late')}>
            I'm running late, start without me
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void say('wait')}>
            Wait for me
          </Button>
        </div>
      ) : null}
      {said ? <StatusLine tone="ok">{SAID[said]}</StatusLine> : null}
      {problem ? <StatusLine tone="warn">{problem}</StatusLine> : null}
    </div>
  );
}
