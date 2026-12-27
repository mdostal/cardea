// "More" in the bottom bar on a phone (PANT-2739). The bar holds the screens where the daily flows start; More
// opens a sheet from the bottom with the other menu entries (PANT-3419). The sheet is a
// native modal dialog: focus stays in it, Escape or a tap outside closes it, and choosing a screen goes there and
// closes it. The button's name stays "More" whatever is open, so a screen reader and a replayed crawl find it the
// same way each time; it is marked when the open screen is one of the sheet's. The sheet is put at the end of the
// page, outside the bar, with a navigation landmark of its own.
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, matchRoute, useLocation, useRouter } from 'wouter';
import { Button } from '../components/Button';
import { MenuIcon } from '../components/icons';
import { addAnotherPath } from '../screens/setup-paths';
import { useLeave } from './motion';
import { useReceptionists } from './receptionists';
import { type Section, sectionMatches } from './routes';
import { useSelection } from './services';

function Sheet({ id, items, onClose }: { id: string; items: readonly Section[]; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { parser } = useRouter();
  const [location] = useLocation();
  const { slug } = useSelection();
  const own = useReceptionists().list?.find((one) => one.slug === slug);
  // Close, Escape and a tap outside send the sheet back down first (PANT-3618); choosing a screen goes there at once.
  const leave = useLeave(ref);
  const dismiss = () => leave(onClose);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a tap on the backdrop; Escape closes the dialog natively.
    <dialog
      ref={ref}
      id={id}
      aria-labelledby={`${id}-title`}
      className="nav-sheet"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onClose={() => {
        if (!ref.current?.open) onClose();
      }}
      // A tap on the backdrop lands on the dialog itself, outside its box; one on its padding is inside the box.
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const box = event.currentTarget.getBoundingClientRect();
        const { clientX: x, clientY: y } = event;
        if (x < box.left || x > box.right || y < box.top || y > box.bottom) dismiss();
      }}
    >
      <h2 id={`${id}-title`}>More</h2>
      <nav aria-label="More screens">
        <ul className="nav-sheet-list">
          {items.map((section) => {
            const active = sectionMatches(section, (pattern) => matchRoute(parser, pattern, location)[0]);
            const Badge = section.badge;
            return (
              <li key={section.path}>
                <Link href={section.path} aria-current={active ? 'page' : undefined} onClick={onClose}>
                  <MenuIcon name={section.icon} />
                  {section.label}
                  {Badge ? <Badge /> : null}
                </Link>
              </li>
            );
          })}
          {/* Keep setup two presses away, as it is through Settings on desktop. */}
          <li>
            <Link href={addAnotherPath(own?.organisation ? own.slug : undefined)} onClick={onClose}>
              Add another receptionist
            </Link>
          </li>
        </ul>
      </nav>
      <Button variant="secondary" className="nav-sheet-close" onClick={dismiss}>
        Close
      </Button>
    </dialog>
  );
}

/** The last item of the phone's bottom bar: the button, and the sheet while it is open. */
export function MoreItem({ items }: { items: readonly Section[] }) {
  const [open, setOpen] = useState(false);
  const { parser } = useRouter();
  const [location] = useLocation();
  const current = items.some((section) =>
    sectionMatches(section, (pattern) => matchRoute(parser, pattern, location)[0]),
  );
  const sheet = useId();
  return (
    <li>
      <button
        type="button"
        className="nav-more"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? sheet : undefined}
        data-current={current ? 'true' : undefined}
        onClick={() => setOpen(true)}
      >
        <MenuIcon name="more" />
        <span>More</span>
      </button>
      {open ? createPortal(<Sheet id={sheet} items={items} onClose={() => setOpen(false)} />, document.body) : null}
    </li>
  );
}
