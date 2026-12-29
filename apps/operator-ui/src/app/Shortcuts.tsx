// Single-key shortcuts (PANT-3425): "g" and a letter goes to a screen, "/" the search box, "j" and "k" through the
// list on the screen, "?" shows them all. They are quiet while someone types or a dialog is open and can be switched
// off (WCAG 2.1.4), since a screen reader or dictation may send single keys. Those that work everywhere never approve
// or change anything.
// PANT-3644: "j" and "k" move a visible focus from row to row (`rows.tsx`), Enter opens the row in focus, and a button
// of that row answers its own key (Approve "y", Turn it down "n", tick "x", Mark read "r") only while the focus is in
// that row. One press presses one button of one row once: a held-down key does not repeat it, and nothing decides
// several changes at once.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'wouter';
import { Button } from '../components/Button';
import { ROW_KEYS } from './rows';
import { EVERYONE, useScope } from './scope';

export const SHORTCUTS_KEY = 'cardea.ui.shortcuts';
/** Sent by the menu's entry to show the list. */
export const SHOW_SHORTCUTS = 'cardea:show-shortcuts';

const GO: readonly { key: string; path: string; label: string }[] = [
  { key: 'h', path: '/home', label: 'Home' },
  { key: 't', path: '/talk', label: 'Talk' },
  { key: 'c', path: '/calls', label: 'Conversations' },
  { key: 'm', path: '/messages', label: 'Messages' },
  { key: 'a', path: '/approvals', label: 'Approvals' },
  { key: 'd', path: '/calendar', label: 'Calendar' },
  { key: 'p', path: '/contacts', label: 'Contacts' },
  { key: 'i', path: '/insights', label: 'Insights' },
  { key: 's', path: '/settings', label: 'Settings' },
];

/** How long "g" waits for its letter. */
const GO_MS = 1500;
/** What "j" and "k" step through: the rows of the lists on the screen (`rows.tsx`). */
const ROWS = 'main [data-row]';

function switchedOff(): boolean {
  try {
    return window.localStorage.getItem(SHORTCUTS_KEY) === 'off';
  } catch {
    return false;
  }
}

/** A box that takes typed keys; a tick box or a button does not. */
const TYPED =
  'textarea, select, [role="textbox"], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"])';

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.closest(TYPED) !== null);
}

/** The row the focus is in, if any. */
function rowHere(): HTMLElement | null {
  const here = document.activeElement;
  return here instanceof HTMLElement ? here.closest<HTMLElement>(ROWS) : null;
}

/** What takes the focus for a row: the link or button that is the whole row, or else the row itself. */
function focusOf(row: HTMLElement): HTMLElement {
  return row.querySelector<HTMLElement>(':scope > a[href], :scope > button') ?? row;
}

function step(by: 1 | -1): void {
  const rows = [...document.querySelectorAll<HTMLElement>(ROWS)].filter((row) => !row.closest('[inert]'));
  if (rows.length === 0) return;
  const here = rows.findIndex((row) => row.contains(document.activeElement));
  const next = rows[here < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, here + by))];
  if (!next) return;
  const target = focusOf(next);
  target.focus();
  target.scrollIntoView?.({ block: 'nearest' });
}

/** The button of the row in focus that answers `key`; never one of a row inside it. */
function rowButton(row: HTMLElement, key: string): HTMLElement | null {
  const all = [...row.querySelectorAll<HTMLElement>('[data-row-key]')];
  return all.find((one) => one.dataset.rowKey === key && one.closest(ROWS) === row) ?? null;
}

const pressable = (one: HTMLElement) =>
  !(one as HTMLButtonElement).disabled && one.getAttribute('aria-disabled') !== 'true' && !one.closest('[inert]');

function List({ several, onClose }: { several: boolean; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [off, setOff] = useState(switchedOff);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const change = (next: boolean) => {
    setOff(next);
    try {
      if (next) window.localStorage.setItem(SHORTCUTS_KEY, 'off');
      else window.localStorage.removeItem(SHORTCUTS_KEY);
    } catch {
      // Storage refused: nothing to remember.
    }
  };
  return (
    <dialog
      ref={ref}
      className="shortcuts"
      aria-labelledby="shortcuts-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id="shortcuts-title">Keyboard shortcuts</h2>
      <dl>
        {GO.map(({ key, label }) => (
          <div key={key}>
            <dt>
              <kbd>g</kbd> <kbd>{key}</kbd>
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
        <div>
          <dt>
            <kbd>j</kbd> <kbd>k</kbd>
          </dt>
          <dd>Next and previous in the list</dd>
        </div>
        <div>
          <dt>
            <kbd>Enter</kbd>
          </dt>
          <dd>Open the row in focus</dd>
        </div>
        <div>
          <dt>
            <kbd>{ROW_KEYS.approve}</kbd> <kbd>{ROW_KEYS.turnDown}</kbd>
          </dt>
          <dd>Approve or turn down the change in focus, one at a time</dd>
        </div>
        <div>
          <dt>
            <kbd>{ROW_KEYS.tick}</kbd> <kbd>{ROW_KEYS.read}</kbd>
          </dt>
          <dd>Tick the message in focus, or mark it read</dd>
        </div>
        <div>
          <dt>
            <kbd>Ctrl</kbd> <kbd>K</kbd>
          </dt>
          <dd>Find a page or switch receptionist</dd>
        </div>
        <div>
          <dt>
            <kbd>/</kbd>
          </dt>
          <dd>Search</dd>
        </div>
        {several ? (
          <>
            <div>
              <dt>
                <kbd>w</kbd>
              </dt>
              <dd>The row of faces, then left and right</dd>
            </div>
            <div>
              <dt>
                <kbd>e</kbd>
              </dt>
              <dd>Everyone's conversations</dd>
            </div>
          </>
        ) : null}
        <div>
          <dt>
            <kbd>?</kbd>
          </dt>
          <dd>This list</dd>
        </div>
      </dl>
      <label className="shortcuts-off">
        <input type="checkbox" checked={!off} onChange={(event) => change(!event.target.checked)} />
        Use single-key shortcuts
      </label>
      <Button variant="secondary" onClick={onClose}>
        Close
      </Button>
    </dialog>
  );
}

export function Shortcuts() {
  const [, navigate] = useLocation();
  const { several, choose } = useScope();
  const [open, setOpen] = useState(false);
  const going = useRef(0);

  useEffect(() => {
    const show = () => setOpen(true);
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (typing(event.target) || document.querySelector('dialog[open]') || switchedOff()) return;
      const key = event.key.toLowerCase();
      const wasGoing = Date.now() - going.current < GO_MS;
      going.current = 0;
      const row = rowHere();
      const button = !wasGoing && row ? rowButton(row, key) : null;
      if (wasGoing) {
        const to = GO.find((one) => one.key === key);
        if (!to) return;
        event.preventDefault();
        navigate(to.path);
      } else if (button) {
        event.preventDefault();
        // One press, one button, once: a key held down sends repeats, which must not decide the next change.
        if (!event.repeat && pressable(button)) button.click();
      } else if (key === 'enter' && row && document.activeElement === row) {
        const href = row.dataset.rowHref;
        if (!href) return;
        event.preventDefault();
        navigate(href);
      } else if (key === 'g') going.current = Date.now();
      else if (key === '?') {
        event.preventDefault();
        setOpen(true);
      } else if (key === '/') {
        const box = document.querySelector<HTMLElement>('main input[type="search"]');
        if (!box) return;
        event.preventDefault();
        box.focus();
      } else if (key === 'w') {
        const row = document.querySelector<HTMLElement>('.who-bar .who-face[tabindex="0"]');
        if (!row) return;
        event.preventDefault();
        row.focus();
      } else if (key === 'e' && several) {
        event.preventDefault();
        choose(EVERYONE);
      } else if (key === 'j' || key === 'k') {
        event.preventDefault();
        step(key === 'j' ? 1 : -1);
      }
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener(SHOW_SHORTCUTS, show);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener(SHOW_SHORTCUTS, show);
    };
  }, [navigate, several, choose]);

  return open ? createPortal(<List several={several} onClose={() => setOpen(false)} />, document.body) : null;
}
