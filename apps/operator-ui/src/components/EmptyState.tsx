import { createContext, type ReactNode, useContext } from 'react';
import { MenuIcon, type MenuIconName } from './icons';
import { Mark } from './Mark';

export const PageIcon = createContext<MenuIconName | undefined>(undefined);

export function EmptyState({
  title,
  complete = false,
  level = 3,
  children,
}: {
  title: string;
  complete?: boolean;
  /** The heading's place in the outline: 3 inside a titled card, 2 straight under the page's title. */
  level?: 2 | 3;
  children?: ReactNode;
}) {
  const icon = useContext(PageIcon);
  const Heading = `h${level}` as const;
  return (
    <div className="empty">
      <span aria-hidden="true">{complete || !icon ? <Mark /> : <MenuIcon name={icon} />}</span>
      <Heading>{title}</Heading>
      {children ? <p>{children}</p> : null}
    </div>
  );
}
