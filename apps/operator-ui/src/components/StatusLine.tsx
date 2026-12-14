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
 */
export function StatusLine({ tone, still = false, children }: { tone: Tone; still?: boolean; children: ReactNode }) {
  const Icon = ICONS[tone];
  return (
    <p className={`status ${tone}`} role={still ? undefined : 'status'}>
      <Icon />
      <span>{children}</span>
    </p>
  );
}
