// What a screen shows while it reads, and when a read failed (PANT-3425): quiet grey lines in place of the text, and
// a plain sentence with "Try again", so a slow or restarted service is never a dead end.
//
// PANT-3618: the grey lines are held back for 150 ms, so an answer that comes quickly draws none and nothing flickers;
// a screen reader still hears "Loading" at once. A list can ask for lines in the shape of its rows (`shape="rows"`): a
// round mark, a name and a shorter line under it, so the rows that arrive take the place the grey ones held.
import { useHeldBack } from '../app/motion';
import { Button } from './Button';
import { StatusLine } from './StatusLine';

export function Loading({
  what,
  lines = 3,
  shape = 'lines',
}: {
  what: string;
  lines?: number;
  shape?: 'lines' | 'rows';
}) {
  const shown = useHeldBack();
  return (
    <div className={shape === 'rows' ? 'skeleton skeleton-rows' : 'skeleton'} role="status">
      <span className="visually-hidden">Loading {what}…</span>
      {shown
        ? Array.from({ length: lines }, (_, line) =>
            shape === 'rows' ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed grey rows, never reordered.
              <span key={line} className="skeleton-row" aria-hidden="true">
                <span className="skeleton-dot" />
                <span className="skeleton-line" />
                <span className="skeleton-line" />
              </span>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed grey lines, never reordered.
              <span key={line} className="skeleton-line" aria-hidden="true" />
            ),
          )
        : null}
    </div>
  );
}

export function Failed({ children, retry }: { children: string; retry(): void }) {
  return (
    <div className="failed">
      <StatusLine tone="warn">{children}</StatusLine>
      <Button variant="secondary" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}
