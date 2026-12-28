// A row of a list that "j" and "k" step through (PANT-3644): Conversations, Messages and Home's "Waiting for you".
// The row takes a visible focus, Enter opens it, and a button inside it may carry a single key that works only while
// the focus is in that row (WCAG 2.1.4: active only on focus). The keys are handled in `Shortcuts`; a row says which
// page it opens with `data-row-href`, or holds a link as its only child, which then takes the focus itself.
import { createContext, type ReactNode, useContext } from 'react';

const InRow = createContext(false);

/** Wraps what a row draws, so the buttons in it show and answer their key. */
export function RowKeys({ children }: { children: ReactNode }) {
  return <InRow.Provider value={true}>{children}</InRow.Provider>;
}

/** The attributes of a row; `href` is the page Enter opens when the row holds no link of its own. */
export function rowProps(href?: string): { 'data-row': ''; 'data-row-href'?: string; tabIndex?: number } {
  return href === undefined ? { 'data-row': '' } : { 'data-row': '', 'data-row-href': href, tabIndex: -1 };
}

/**
 * What a control inside a row gets for its key; nothing outside a row, where the key would do nothing. The key is
 * drawn by the style sheet from `data-row-key` while the row has the focus, so the control's own text stays as it is.
 */
export function useRowKey(key: string | undefined): { 'data-row-key'?: string; 'aria-keyshortcuts'?: string } {
  const inRow = useContext(InRow);
  return inRow && key ? { 'data-row-key': key, 'aria-keyshortcuts': key } : {};
}

/** The keys a row's buttons use; none of them is a key of the shortcuts that work everywhere. */
export const ROW_KEYS = {
  approve: 'y',
  turnDown: 'n',
  tick: 'x',
  read: 'r',
} as const;
