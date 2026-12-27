import type { ReactNode } from 'react';
import { Mark } from './Mark';

export function EmptyState({
  title,
  level = 3,
  children,
}: {
  title: string;
  /** The heading's place in the outline: 3 inside a titled card, 2 straight under the page's title. */
  level?: 2 | 3;
  children?: ReactNode;
}) {
  const Heading = `h${level}` as const;
  return (
    <div className="empty">
      <span aria-hidden="true">
        <Mark />
      </span>
      <Heading>{title}</Heading>
      {children ? <p>{children}</p> : null}
    </div>
  );
}
