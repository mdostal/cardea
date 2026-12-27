import type { ReactNode } from 'react';

/** The words on the closed line that holds a kept terminal command (PANT-3649). */
export const AT_A_TERMINAL = 'At a terminal';

/**
 * A terminal command kept on a page, closed under one "At a terminal" line (PANT-3649, D133, D135).
 * No page sends a person to a terminal: the sentence above it names the page and button. This holds
 * only what no page can do yet, or what is decided at a terminal on purpose (D41, `docs/browser-approvals.md`),
 * and is listed in `docs/operator-ui.md`. `command` is shown as code; `children` is any note before it.
 */
export function AtATerminal({
  command,
  children,
  className,
}: {
  command?: string | readonly string[];
  children?: ReactNode;
  className?: string;
}) {
  const lines = command === undefined ? [] : typeof command === 'string' ? [command] : command;
  return (
    <details className={className ? `at-a-terminal ${className}` : 'at-a-terminal'}>
      <summary className="small">{AT_A_TERMINAL}</summary>
      {children}
      {lines.map((line) => (
        <p key={line} className="small">
          <code>{line}</code>
        </p>
      ))}
    </details>
  );
}
