// Today's meetings of one receptionist (PANT-3419), for Home and Calendar: the time, where it is, what state it is
// in and its title. The title and organiser come from the invitation, so they are outside text: they reach the
// screen only through `UntrustedText`, as text.
import { Link } from 'wouter';
import { untrustedAt } from '../api/operations';
import { Loading } from '../components/Loading';
import { UntrustedText } from '../components/UntrustedText';
import { isToday, when } from '../records/text';
import { platformText, stateText } from './text';
import { useMeetings } from './useMeetings';

export function TodayMeetings({
  slug,
  now = new Date(),
  calendarLink = false,
}: {
  slug: string;
  now?: Date;
  /** Offers the way to the calendar when there is nothing today; Calendar itself does not. */
  calendarLink?: boolean;
}) {
  const { list, problem } = useMeetings(slug);
  if (problem === 'failed' || (problem === 'offline' && !list)) return <p className="muted">Meetings unavailable</p>;
  if (!list) return <Loading what="meetings" lines={2} />;
  const today = list.meetings
    .map((meeting, index) => ({ meeting, index }))
    .filter(({ meeting }) => isToday(meeting.starts_at, now))
    .sort((a, b) => Date.parse(a.meeting.starts_at) - Date.parse(b.meeting.starts_at));
  if (today.length === 0) {
    return (
      <p className="muted none-today">
        No meetings today. {calendarLink ? <Link href="/calendar">Open the calendar</Link> : null}
      </p>
    );
  }
  return (
    <ul className="today-meetings">
      {today.map(({ meeting, index }) => {
        const title = untrustedAt(list.untrusted, `meetings[${index}].title`);
        return (
          <li key={meeting.id} data-meeting={meeting.id}>
            <Link href="/meetings">
              <time dateTime={meeting.starts_at}>{when(meeting.starts_at)}</time> {platformText(meeting.platform)}
              <span className="small muted"> · {stateText(meeting.state)}</span>
            </Link>
            {title ? (
              <UntrustedText text={title.text} source={title.source} truncated={title.truncated} inline />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
