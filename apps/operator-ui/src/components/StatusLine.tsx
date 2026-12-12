import type { ReactNode } from 'react';
import { BlockedIcon, CheckIcon, InfoIcon, PauseIcon } from './icons';

export type Tone = 'ok' | 'warn' | 'bad' | 'info';

const ICONS: Record<Tone, () => ReactNode> = {
  ok: CheckIcon,
  warn: PauseIcon,
  bad: BlockedIcon,
  info: InfoIcon,
};

/** One line of state (the monitor, a connection, a forward), with an icon so colour is never the only cue. */
export function StatusLine({ tone, children }: { tone: Tone; children: ReactNode }) {
  const Icon = ICONS[tone];
  return (
    <p className={`status ${tone}`} role="status">
      <Icon />
      <span>{children}</span>
    </p>
  );
}
