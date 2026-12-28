import type { ReactNode } from 'react';
import { BlockedIcon, CheckIcon, InfoIcon, PauseIcon } from './icons';

export type Tone = 'ok' | 'warn' | 'bad' | 'info';

const ICONS: Record<Tone, () => ReactNode> = {
  ok: CheckIcon,
  warn: PauseIcon,
  bad: BlockedIcon,
  info: InfoIcon,
};

/**
 * One line of state (the monitor, a connection, a forward), with an icon so colour is never the only cue.
 * `still` is for a state in a list, which is read with its row and not announced when it changes.
 * A problem is an alert, because a line that arrives already filled is often not read otherwise.
 */
export function StatusLine({
  tone,
  still = false,
  id,
  children,
}: {
  tone: Tone;
  still?: boolean;
  /** For the box this line is about, which points to it with `aria-describedby`. */
  id?: string;
  children: ReactNode;
}) {
  const Icon = ICONS[tone];
  return (
    <p id={id} className={`status ${tone}`} role={still ? undefined : tone === 'bad' ? 'alert' : 'status'}>
      <Icon />
      <span>{children}</span>
    </p>
  );
}
