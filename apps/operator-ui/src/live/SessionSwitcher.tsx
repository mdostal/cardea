// Shown only while more than one call is live. Options name a call by its short id and start time,
// never by caller text.
import type { SessionView } from './reduce';
import { shortId } from './text';

function startTime(view: SessionView): string {
  const start = view.session.startedAt;
  if (start === null) return '';
  const date = new Date(start);
  const two = (n: number) => String(n).padStart(2, '0');
  return ` · from ${two(date.getHours())}:${two(date.getMinutes())}`;
}

export interface SessionSwitcherProps {
  live: readonly SessionView[];
  selected: string;
  onSelect(id: string): void;
}

export function SessionSwitcher({ live, selected, onSelect }: SessionSwitcherProps) {
  if (live.length < 2) return null;
  return (
    <label className="live-switch">
      <span className="small muted">{live.length} calls live </span>
      <select
        className="field"
        aria-label="Live call"
        value={selected}
        onChange={(event) => onSelect(event.target.value)}
      >
        {live.map((view) => (
          <option key={view.session.id} value={view.session.id}>
            call {shortId(view.session.id)}
            {startTime(view)}
          </option>
        ))}
      </select>
    </label>
  );
}
