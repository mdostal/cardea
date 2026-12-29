// The phone line and the time that Conversations and Insights are narrowed to alike (PANT-3817, PANT-3892).
import { PERIODS, type Period } from './period';
import type { Line } from './useLines';

export const DURING: Readonly<Record<string, string>> = {
  today: ' today',
  yesterday: ' yesterday',
  week: ' in the last 7 days',
  month: ' in the last 30 days',
  own: ' on these dates',
};

export interface LineAndWhenProps {
  line: string | null;
  period: Period;
  from: string;
  to: string;
  lines: readonly Line[];
  set(change: Partial<Record<'line' | 'when' | 'from' | 'to', string | null>>): void;
}

export function LineAndWhen({ line, period, from, to, lines, set }: LineAndWhenProps) {
  const known = line === null || lines.some((one) => one.id === line);
  return (
    <>
      {lines.length > 1 || !known ? (
        <label>
          <span className="small muted">Phone line </span>
          <select className="field" value={line ?? ''} onChange={(event) => set({ line: event.target.value })}>
            <option value="">Every line</option>
            {lines.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
            {known ? null : <option value={line ?? ''}>A line that is no longer here</option>}
          </select>
        </label>
      ) : null}
      <label>
        <span className="small muted">When </span>
        <select
          className="field"
          value={period}
          onChange={(event) => set({ when: event.target.value, from: null, to: null })}
        >
          {PERIODS.map((one) => (
            <option key={one.value} value={one.value}>
              {one.label}
            </option>
          ))}
        </select>
      </label>
      {period === 'own' ? (
        <>
          <label>
            <span className="small muted">From </span>
            <input
              type="date"
              className="field"
              value={from}
              max={to || undefined}
              onChange={(event) => set({ from: event.target.value })}
            />
          </label>
          <label>
            <span className="small muted">Until, that day too </span>
            <input
              type="date"
              className="field"
              value={to}
              min={from || undefined}
              onChange={(event) => set({ to: event.target.value })}
            />
          </label>
        </>
      ) : null}
    </>
  );
}
