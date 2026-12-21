// Serialized into the Meet tab. Page text never becomes code, a selector or markup.
// Recheck the host indicator, room, unique row and exact label in the same task as the click.
export function knockDialog({
  path,
  action,
}: {
  path: string;
  action?: { name: string; deny: boolean };
}): string[] | null {
  if (location.origin !== 'https://meet.google.com' || location.pathname !== path) return null;
  const visible = (el: HTMLElement) =>
    !el.closest('[hidden],[aria-hidden="true"],[inert]') && el.checkVisibility({ visibilityProperty: true });
  if (!Array.from(document.querySelectorAll<HTMLElement>('button[aria-label="Host controls"]')).some(visible))
    return null;
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button[aria-label]')).filter(
    (b) => visible(b) && !b.disabled,
  );
  const names = buttons.flatMap((b) =>
    b.ariaLabel?.startsWith('Admit ') && b.ariaLabel !== 'Admit all' ? [b.ariaLabel.slice(6)] : [],
  );
  if (!action) return names;
  const label = (action.deny ? 'Deny ' : 'Admit ') + action.name;
  const targets = buttons.filter((b) => b.ariaLabel === label);
  if (names.filter((n) => n === action.name).length !== 1 || targets.length !== 1) return null;
  targets[0]?.click();
  return [];
}
