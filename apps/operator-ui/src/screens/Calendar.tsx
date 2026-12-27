// Calendar (PANT-3419): today's meetings and the bookings the assistant took, in one place. A booking request
// that waits for a yes shows here with its count, and on Home; cancelling a booking asks once and says the guest is
// told. The full meeting list, with joining by hand and chat import, stays under Conversations, Meetings.
import { Link } from 'wouter';
import { useConnections } from '../app/connections';
import { useSelection } from '../app/services';
import { EmptyState } from '../components/EmptyState';
import { BookingsSection } from '../meetings/BookingsSection';
import { TodayMeetings } from '../meetings/TodayMeetings';
import { MEETINGS_PATH } from './Meetings';
import { reconfigurePath } from './Settings';

export const CALENDAR_PATH = '/calendar';

/** Without a booking calendar nobody can book: say so where the operator looks for bookings (PANT-3424). */
function ConnectCalendar({ slug }: { slug: string }) {
  const connections = useConnections(slug);
  if (!connections) return null;
  if (connections.has('booking')) {
    return (
      <p className="small">
        People book you on {connections.adapterLabel('booking') ?? 'your calendar'}.{' '}
        <Link href={reconfigurePath('booking')}>Change what callers can book</Link>
      </p>
    );
  }
  return (
    <section className="card callout" aria-labelledby="calendar-connect">
      <h2 id="calendar-connect">No calendar connected yet</h2>
      <p>
        Connect Cal.com, Calendly or Google Calendar and your assistant offers your free times to callers. A picked time
        waits for your yes.
      </p>
      <Link href={reconfigurePath('booking')} className="btn btn-primary">
        Connect a calendar
      </Link>
    </section>
  );
}

export function Calendar() {
  const { slug } = useSelection();
  return (
    <section aria-labelledby="screen-title" className="calendar-screen">
      <h1 id="screen-title">Calendar</h1>
      {slug ? (
        <>
          <ConnectCalendar slug={slug} />
          <section className="card" aria-labelledby="calendar-today">
            <h2 id="calendar-today">Today</h2>
            <TodayMeetings slug={slug} />
            <p className="small">
              <Link href={MEETINGS_PATH}>All meetings</Link>
            </p>
          </section>
          <BookingsSection slug={slug} />
        </>
      ) : (
        <EmptyState title="No receptionist selected">Choose a receptionist in the top bar.</EmptyState>
      )}
    </section>
  );
}
