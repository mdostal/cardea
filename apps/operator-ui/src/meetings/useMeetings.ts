// One receptionist's meetings, kept current: read when the screen opens, after every `meeting.state`
// event, when the page gets the focus again and every half minute while it is visible (an event that
// falls into a dropped connection is not sent again). An answer that does not come leaves the list that
// was there, marked as old.
import { useCallback, useEffect, useRef, useState } from 'react';
import { OperationError } from '../api/client';
import type { MeetingRow, Untrusted } from '../api/operations';
import { useServices } from '../app/services';
import { MAX_PAGE } from '../records/text';

export const MEETINGS_REFRESH_MS = 30_000;

export interface MeetingList {
  meetings: readonly MeetingRow[];
  /** The outside text of the same answer: `meetings[<i>].title` and `.organiser`. */
  untrusted: Untrusted;
  readAt: number;
}

export interface Meetings {
  list: MeetingList | null;
  /** Why the last read failed: no answer at all, or an answer that is an error. Null when it worked. */
  problem: 'offline' | 'failed' | null;
  reload(): Promise<void>;
}

export function useMeetings(slug: string | null): Meetings {
  const { client, openStream } = useServices();
  const [list, setList] = useState<MeetingList | null>(null);
  const [problem, setProblem] = useState<Meetings['problem']>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!slug) return;
    const mine = ++latest.current;
    try {
      const result = await client.call('meetings.list', { slug, limit: MAX_PAGE });
      if (mine !== latest.current || result.kind !== 'done') return;
      setList({ meetings: result.data.meetings, untrusted: result.untrusted, readAt: Date.now() });
      setProblem(null);
    } catch (error) {
      if (mine !== latest.current) return;
      setProblem(error instanceof OperationError && error.code === 'network' ? 'offline' : 'failed');
    }
  }, [client, slug]);

  useEffect(() => {
    setList(null);
    setProblem(null);
    if (!slug) return;
    void reload();
    const again = () => void reload();
    const visible = () => {
      if (document.visibilityState !== 'hidden') again();
    };
    const stream = openStream({ slug, onEvent: (event) => event.type === 'meeting.state' && again() });
    const timer = setInterval(visible, MEETINGS_REFRESH_MS);
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', visible);
    return () => {
      latest.current++;
      stream.close();
      clearInterval(timer);
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [slug, reload, openStream]);

  return { list, problem, reload };
}
