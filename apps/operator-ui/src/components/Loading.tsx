// What a screen shows while it reads, and when a read failed (PANT-3425): quiet grey lines in place of the text, and
// a plain sentence with "Try again", so a slow or restarted service is never a dead end.
import { Button } from './Button';
import { StatusLine } from './StatusLine';

export function Loading({ what, lines = 3 }: { what: string; lines?: number }) {
  return (
    <div className="skeleton" role="status">
      <span className="visually-hidden">Loading {what}…</span>
      {Array.from({ length: lines }, (_, line) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed grey lines, never reordered.
        <span key={line} className="skeleton-line" aria-hidden="true" />
      ))}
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
