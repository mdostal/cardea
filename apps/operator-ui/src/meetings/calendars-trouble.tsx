// What the two parts of "On your calendars" share: why the calendars cannot be read, with the way to fix it.
import { Link } from 'wouter';
import { OperationError } from '../api/client';
import type { CalendarsProblem } from '../api/operations';
import { StatusLine, type Tone } from '../components/StatusLine';

/** Where Google is connected: the same page the Calendar screen links to. */
const CONNECT_PATH = '/settings/reconfigure/booking';

export type Said = { tone: Tone; text: string } | null;

/** The person said no to the question, so nothing was sent. */
export const declined = (error: unknown) => error instanceof OperationError && error.code === 'confirm_declined';

export function CalendarsTrouble({ problem }: { problem: CalendarsProblem }) {
  return (
    <div data-problem={problem.code}>
      <StatusLine tone="warn">
        {problem.says} {problem.fix}
      </StatusLine>
      {problem.code === 'not_read' ? null : (
        <p className="small">
          <Link href={CONNECT_PATH}>Connect Google</Link>
        </p>
      )}
    </div>
  );
}
