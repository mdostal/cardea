// How the receptionist gets into one meeting (PANT-4299): the way, what it can do there, why nothing earlier in the order
// is used, and what would help where there is no way. The server's fixed words, never anything from the invitation.
import type { MeetingGoesIn } from '../api/operations';
import { StatusLine } from '../components/StatusLine';
import { wayLabel } from './way-labels';

export function MeetingWayIn({ goesIn }: { goesIn: MeetingGoesIn }) {
  const { way, says, at_door, passed, helps } = goesIn;
  return (
    <div className="small" data-goes-in={way ?? 'none'}>
      {at_door || way === null ? (
        <StatusLine still tone="warn">
          {says}
        </StatusLine>
      ) : (
        <p>{says}</p>
      )}
      {helps.length > 0 ? (
        <ul aria-label="What would help">
          {helps.map((help) => (
            <li key={help}>{help}</li>
          ))}
        </ul>
      ) : null}
      {passed.length > 0 ? (
        <details>
          <summary>{way === null ? 'Why no way works' : 'Why not another way'}</summary>
          <ul>
            {passed.map((one) => (
              <li key={one.way}>
                {wayLabel(one.way)}: {one.says}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
