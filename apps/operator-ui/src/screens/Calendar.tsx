// Calendar (PANT-3419): today's meetings and the bookings the assistant took, in one place. A booking request
// that waits for a yes shows here with its count, and on Home; cancelling a booking asks once and says the guest is
// told. The full meeting list, with joining by hand and chat import, stays under Conversations, Meetings.
import { Link } from 'wouter';
import { useSelection } from '../app/services';
import { EmptyState } from '../components/EmptyState';
import { BookingsSection } from '../meetings/BookingsSection';
import { TodayMeetings } from '../meetings/TodayMeetings';
import { MEETINGS_PATH } from './Meetings';

export const CALENDAR_PATH = '/calendar';

export function Calendar() {
  const { slug } = useSelection();
  return (
    <section aria-labelledby="screen-title" className="calendar-screen">
      <h1 id="screen-title">Calendar</h1>
      {slug ? (
        <>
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
        <EmptyState title="No receptionist selected" />
      )}
    </section>
  );
}
