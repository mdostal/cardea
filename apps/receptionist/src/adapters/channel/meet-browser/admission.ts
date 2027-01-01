interface Button {
  textContent: string | null;
  getAttribute(name: string): string | null;
  disabled: boolean;
  closest(selector: string): unknown;
  checkVisibility(options: { visibilityProperty: boolean }): boolean;
  click(): void;
}
declare const document: { querySelectorAll(selector: string): ArrayLike<Button> };
declare const location: { origin: string; pathname: string };

// Serialized into the Meet tab. Page text never becomes code, a selector or markup.
// Recheck the room, unique row and exact label in the same task as the click.
export function knockDialog({
  path,
  action,
}: {
  path: string;
  action?: { name: string; deny: boolean };
}): string[] | null {
  if (location.origin !== 'https://meet.google.com' || location.pathname !== path) return null;
  const visible = (el: Button) =>
    !el.closest('[hidden],[aria-hidden="true"],[inert]') && el.checkVisibility({ visibilityProperty: true });
  // Whether this account may open the door is Meet's to say: it shows the Admit buttons only to somebody who may,
  // and that can be a guest while the organiser is not there, without any host controls (PANT-4774).
  // Meet lists waiting guests in a pop-up, or in the People panel under "Waiting to be admitted".
  const buttons = Array.from(
    document.querySelectorAll(
      '[role="dialog"] button[aria-label],[role="region"][aria-label^="Waiting to be admitted"] button[aria-label]',
    ),
  ).filter((b) => visible(b) && !b.disabled);
  const names = buttons.flatMap((b) => {
    const label = b.getAttribute('aria-label');
    return label?.startsWith('Admit ') && !/^Admit all(?:\s|$)/iu.test(label) ? [label.slice(6)] : [];
  });
  if (!action) {
    // The panel is closed at first: only this notice says somebody waits. Opening it admits nobody.
    if (names.length === 0)
      Array.from(
        document.querySelectorAll(
          '[role="region"][aria-label="Call feature notifications and actions"] [role="button"]',
        ),
      )
        .find((b) => visible(b) && /^\s*(?:person_add)?\s*\d+ guests? waiting/i.test(b.textContent ?? ''))
        ?.click();
    return names;
  }
  if (/^all(?:\s|$)/iu.test(action.name)) return null;
  const label = (action.deny ? 'Deny ' : 'Admit ') + action.name;
  const targets = buttons.filter((b) => b.getAttribute('aria-label') === label);
  if (names.filter((n) => n === action.name).length !== 1 || targets.length !== 1) return null;
  targets[0]?.click();
  return [];
}
