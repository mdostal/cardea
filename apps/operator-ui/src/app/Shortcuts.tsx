// Single-key shortcuts (PANT-3425): "g" and a letter goes to a screen, "/" the search box, "j" and "k" through the
// list on the screen, "?" shows them all. They are quiet while someone types or a dialog is open, never approve or
// change anything, and can be switched off (WCAG 2.1.4), since a screen reader or dictation may send single keys.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'wouter';
import { Button } from '../components/Button';

export const SHORTCUTS_KEY = 'cardea.ui.shortcuts';
/** Sent by the menu's entry to show the list. */
export const SHOW_SHORTCUTS = 'cardea:show-shortcuts';

const GO: readonly { key: string; path: string; label: string }[] = [
  { key: 'h', path: '/home', label: 'Home' },
  { key: 't', path: '/talk', label: 'Talk' },
  { key: 'c', path: '/calls', label: 'Calls' },
  { key: 'm', path: '/messages', label: 'Messages' },
  { key: 'a', path: '/approvals', label: 'Approvals' },
  { key: 'd', path: '/calendar', label: 'Calendar' },
  { key: 'p', path: '/contacts', label: 'Contacts' },
  { key: 's', path: '/settings', label: 'Settings' },
];

/** How long "g" waits for its letter. */
const GO_MS = 1500;
/** What "j" and "k" step through: the rows of a call or contact list, and each card that waits for a yes. */
const ROWS = 'main .call-row > a, main [data-held], main [data-approval-id]';

function switchedOff(): boolean {
  try {
    return window.localStorage.getItem(SHORTCUTS_KEY) === 'off';
  } catch {
    return false;
  }
}

function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]') !== null)
  );
}

function step(by: 1 | -1): void {
  const rows = [...document.querySelectorAll<HTMLElement>(ROWS)];
  if (rows.length === 0) return;
  const here = rows.findIndex((row) => row.contains(document.activeElement));
  const next = rows[here < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, here + by))];
  // A card is not a control: its first button takes the focus.
  const target = next?.matches('a') ? next : next?.querySelector<HTMLElement>('button, a');
  target?.focus();
  target?.scrollIntoView?.({ block: 'nearest' });
}

function List({ onClose }: { onClose(): void }) {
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
      if (wasGoing) {
        const to = GO.find((one) => one.key === key);
        if (!to) return;
        event.preventDefault();
        navigate(to.path);
      } else if (key === 'g') going.current = Date.now();
      else if (key === '?') {
        event.preventDefault();
        setOpen(true);
      } else if (key === '/') {
        const box = document.querySelector<HTMLElement>('main input[type="search"]');
        if (!box) return;
        event.preventDefault();
        box.focus();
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
  }, [navigate]);

  return open ? createPortal(<List onClose={() => setOpen(false)} />, document.body) : null;
}
